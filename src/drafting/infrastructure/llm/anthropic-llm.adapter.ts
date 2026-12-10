import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import Anthropic from '@anthropic-ai/sdk';
import { PinoLogger } from 'nestjs-pino';
import { AppConfigService } from '../../../config/app-config.service';
import { ClientSettings } from '../../../client-configs/application/client-settings.service';
import { currentClientContext } from '../../../client-configs/domain/client-context';
import type { DraftArticleRequest, DraftArticleResult, ClaimVerificationResult, LlmJudgeResult, LlmPort, SpanRepairResult, SpanRepairUnit, TokenUsage, VerifiedClaim } from '../../domain/ports/llm.port';
import { WEB_SEARCH_PORT, type WebSearchPort } from '../../domain/ports/web-search.port';
import { fingerprintResearchRequest, type ResearchBundle } from '../../domain/research-bundle';
import { LlmError, LlmNotConfiguredError } from '../../domain/errors/llm.error';
import {
  CLAIM_LEDGER_REPROMPT,
  FETCH_URL_TOOL_NAME,
  FETCH_URL_TOOL_DESCRIPTION,
  FETCH_URL_TOOL_URL_PARAM_DESCRIPTION,
  MAX_TOOL_LOOP_TURNS,
  SEARCH_TOOL_DESCRIPTION,
  SEARCH_TOOL_NAME,
  SEARCH_TOOL_QUERY_PARAM_DESCRIPTION,
  buildClaimLedgerPrompt,
  buildCritiqueAndRevisePrompt,
  buildDraftFromLedgerPrompt,
  buildEnvelopeReprompt,
  buildResearchPhaseUserMessage,
  buildRevisionResearchPhaseUserMessage,
  buildSystemPrompt,
  CLAIM_ID_TAG_RE,
  parseClaimLedger,
  parseDraftEnvelopeDetailed,
  stripClaimIdTags,
  RESEARCH_PHASE_NUDGE_PROMPT,
  stripLeadingDuplicateH1,
  WRITE_PHASE_FALLBACK_PROMPT,
} from '../../domain/drafting-prompts';
import { DETERMINISTIC_TOOL_DEFINITIONS, executeDeterministicTool, isDeterministicTool } from '../../domain/deterministic-tools';
import { recordRunSource } from '../../domain/source-log';
import { fetchAndExtract, isFetchAllowed } from './fetch-url-content';
import { retryWithBackoff } from '../../../common/retry-with-backoff';
import { llmCallRetryBaseDelayMs, llmCallTimeoutMs } from '../../../common/pipeline-retry-policy';
import { buildJudgePrompt, JUDGE_JSON_REPROMPT, parseLlmJudgeResponse } from '../../../scoring/domain/llm-judge-schema';
import {
  buildClaimVerificationPrompt,
  CLAIM_VERIFY_JSON_REPROMPT,
  parseClaimVerificationResponse,
} from '../../domain/claim-verification';
import {
  buildSpanRepairPrompt,
  SPAN_REPAIR_JSON_REPROMPT,
  parseSpanRepairResponse,
} from '../../domain/span-repair';

const MAX_TOKENS = 4096;
/** Per-call retries on top of the SDK's own retry: 2 retries means up to 3 attempts per real HTTP call. */
const LLM_CALL_RETRIES = 2;

/**
 * HTTP status of the underlying provider error, when it carries one. Duck-
 * typed (not instanceof Anthropic.APIError) so the classification also works
 * under module mocks and for non-Anthropic-wrapped failures (DNS, socket
 * reset) that have no status at all.
 */
function errorStatusCode(e: unknown): number | undefined {
  const status = (e as { status?: unknown } | null | undefined)?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * Which call failures deserve a same-conversation retry: 429 (rate limit),
 * 408, and the 5xx band (500/502/503 plus Anthropic's 529 overloaded) —
 * plus anything with NO status (network/timeout/DNS), where a fresh attempt
 * is the standard recovery. 4xx other than 429/408 is a request problem
 * (bad params, tool-history mismatch): retrying the identical request can
 * never succeed, so it fails fast to the step/job layers above.
 */
function isRetryableApiStatus(status: number | undefined): boolean {
  if (status === undefined) return true;
  return status === 408 || status === 429 || status >= 500;
}

/**
 * True when the conversation history already contains tool_use/tool_result
 * blocks. Load-bearing for the request shape: Anthropic's API rejects any
 * request whose message history has tool blocks but omits the `tools`
 * declaration — the live 400s "invalid params, tool call and result not
 * match (2013)" / "tool call result does not follow tool call (2013)" that
 * killed real draft jobs (2026-10, ship manifests 06063700 / 6b75e809) came
 * from the critique/reprompt/fallback calls passing allowSearch=false after
 * real searches had happened. plan.md's hypothesis ("Anthropic rejects calls
 * that omit `tools` when history has tool blocks") confirmed against the API.
 */
function historyHasToolBlocks(messages: Anthropic.Messages.MessageParam[]): boolean {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use' || b.type === 'tool_result'),
  );
}

/**
 * Synthetic tool_result blocks for tool_use blocks the pipeline
 * deliberately did NOT execute (the budget-exhausted forced answer, and
 * the recovery nudge after it). The API requires every tool_use in the
 * history to be followed by a tool_result: the moment any later message
 * follows an unpaired tool_use, the request 400s with "invalid params,
 * tool call result does not follow tool call (2013)" (live 400,
 * 2026-10, right after the nudge landed). The message also tells the
 * model in-band why its call did not run, steering the next turn back
 * to plain text.
 */
const SKIPPED_TOOL_RESULT =
  'Tool budget exhausted: this call was not executed. Do not call more tools; answer in plain text now.';

function syntheticResultsFor(content: Anthropic.Messages.ContentBlock[]): Anthropic.Messages.ToolResultBlockParam[] {
  return content
    .filter((b): b is Anthropic.Messages.ToolUseBlock => b.type === 'tool_use')
    .map((b) => ({ type: 'tool_result' as const, tool_use_id: b.id, content: SKIPPED_TOOL_RESULT }));
}

/** A single draft/revise/judge call can be several real API calls (tool loop + critique pass + reprompts) — usage is the SUM across all of them, not just the last one. */
interface MutableUsage {
  inputTokens: number;
  outputTokens: number;
}
function newUsageAccumulator(): MutableUsage {
  return { inputTokens: 0, outputTokens: 0 };
}
function addUsage(acc: MutableUsage, response: Anthropic.Messages.Message): void {
  acc.inputTokens += response.usage.input_tokens;
  acc.outputTokens += response.usage.output_tokens;
}

/**
 * The seam between the research and write halves of the draft pipeline
 * (runResearchPhase → runWritePhase): everything phases 1-2 accumulate and
 * phases 3-4 consume. A ResearchBundle is this state serialized
 * (stateFromBundle) so a failed write phase can be re-run from a persisted
 * bundle without re-running the research tool loop.
 */
interface DraftPipelineState {
  /** Conversation through the claim-ledger pass (ends with the ledger assistant turn). */
  messages: Anthropic.Messages.MessageParam[];
  sources: Set<string>;
  evidence: Map<string, string>;
  toolCalls: Array<{ tool: string; input: Record<string, unknown>; output: string }>;
  claimLedger: VerifiedClaim[] | null;
  researchSummary: string;
  toolBudgetExhausted: boolean;
  usage: MutableUsage;
}

/**
 * A CLIENT-side tool definition (plain `Tool`, not one of Anthropic's
 * `web_search_2...` server-tool types) — Claude can only request this
 * tool via a `tool_use` block; it cannot execute a search itself. Our
 * own code (see executeTool below) is what actually calls WebSearchPort.
 */
const WEB_SEARCH_TOOL: Anthropic.Messages.Tool = {
  name: SEARCH_TOOL_NAME,
  description: SEARCH_TOOL_DESCRIPTION,
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: SEARCH_TOOL_QUERY_PARAM_DESCRIPTION },
    },
    required: ['query'],
  },
};

/**
 * fetch_url — full-text retrieval for URLs this session's search already
 * surfaced (the SSRF allowlist lives in fetch-url-content.ts). Client
 * tool, executed by our code inside the loop, same as web_search.
 */
const FETCH_URL_TOOL: Anthropic.Messages.Tool = {
  name: FETCH_URL_TOOL_NAME,
  description: FETCH_URL_TOOL_DESCRIPTION,
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: FETCH_URL_TOOL_URL_PARAM_DESCRIPTION },
    },
    required: ['url'],
  },
};

/**
 * The deterministic tools (convert_time / days_between / calc), mapped
 * from the provider-neutral domain definitions into Anthropic's native
 * tool shape. Descriptions (the WHEN-to-call contract) stay identical
 * across providers because they come from the same source.
 */
const DETERMINISTIC_TOOLS: Anthropic.Messages.Tool[] = DETERMINISTIC_TOOL_DEFINITIONS.map((d) => ({
  name: d.name,
  description: d.description,
  input_schema: d.inputSchema as Anthropic.Messages.Tool.InputSchema,
}));

/**
 * Every client tool this adapter can execute. Passed as a whole whenever
 * tools are declared: the API requires ALL history-referenced tools on
 * every request once the history has tool blocks (see
 * historyHasToolBlocks), and the deterministic/fetch tools must be
 * visible in exactly the same requests.
 */
const ALL_TOOLS: Anthropic.Messages.Tool[] = [WEB_SEARCH_TOOL, FETCH_URL_TOOL, ...DETERMINISTIC_TOOLS];

/**
 * Drafts articles with Claude, using a CLIENT-side tool-calling loop
 * for web research — deliberately NOT Anthropic's native hosted
 * web_search tool. That would run search invisibly inside Anthropic's
 * own infrastructure; this way every query Claude issues and every
 * result it gets back passes through our own WebSearchPort call, is
 * logged, and is fully inspectable — full control, nothing delegated.
 *
 * Mechanically: Claude returns a `tool_use` block instead of finishing
 * when it wants to search. We execute the real search via
 * WebSearchPort, hand the real results back as a `tool_result`, and
 * send another request with the extended conversation — repeating
 * until Claude stops requesting the tool (or MAX_TOOL_LOOP_TURNS is
 * hit, in which case one final call forces a text-only answer rather
 * than looping forever). After a draft exists, one bounded extra turn
 * asks Claude to critique and revise its own draft (see
 * CRITIQUE_AND_REVISE_PROMPT, shared with every other LlmPort
 * implementation — see drafting-prompts.ts).
 */
@Injectable()
export class AnthropicLlmAdapter implements LlmPort {
  /**
   * Anthropic clients keyed by clientKey ('' = the env-default config) with
   * the credentials they were built from alongside (Sentinel review: keying
   * by `${baseUrl}|${apiKey}` appended a new entry on EVERY secret rotation
   * and grew without bound). An Anthropic client is fully determined by
   * (apiKey, baseUrl), so a cached entry is reused only while BOTH still
   * match — a rotation REPLACES in place and the map stays bounded by
   * #clientKeys + 1. Concurrent drafts for different blogs never share
   * credentials, since each blog resolves its own entry.
   */
  private readonly clients = new Map<string, { apiKey: string | undefined; baseUrl: string | undefined; client: Anthropic }>();

  constructor(
    private readonly config: AppConfigService,
    @Inject(WEB_SEARCH_PORT) private readonly webSearch: WebSearchPort,
    private readonly logger: PinoLogger,
    /** Optional: present in the Nest app (looked up lazily), absent in unit tests → env defaults only. */
    private readonly moduleRef?: ModuleRef,
  ) {
    this.logger.setContext(AnthropicLlmAdapter.name);
  }

  /**
   * The effective LLM config for one call: the request's client's own config
   * (setClientLlmConfig) merged over the ANTHROPIC_* env defaults. Precedence
   * for `explicitClientKey` (Sentinel review WARN — documented so callers can
   * choose deliberately):
   *   - a string            → that client;
   *   - undefined (omitted) → the ambient client context, if the surrounding
   *                           flow runs inside runAsClient (else the env default);
   *   - null                → EXPLICITLY deployment-wide: ignore the ambient
   *                           context (e.g. a cross-client batch that must not
   *                           consume one tenant's key/quota/model) and use
   *                           the ANTHROPIC_* env.
   */
  private async resolveLlm(explicitClientKey?: string | null): Promise<{ client: Anthropic; model: string }> {
    const clientKey = explicitClientKey === null ? undefined : (explicitClientKey ?? currentClientContext()?.clientKey);
    const env = this.config.anthropic;
    let apiKey = env.apiKey;
    let baseUrl = env.baseUrl;
    let model = env.model;
    if (clientKey) {
      const perClient = await this.clientSettings()?.resolveLlm(clientKey);
      if (perClient) {
        apiKey = perClient.apiKey ?? apiKey;
        model = perClient.model ?? model;
        if (perClient.apiKey) {
          // A per-blog key must NEVER ride the deployment-wide env baseUrl —
          // ANTHROPIC_BASE_URL may point at another tenant's proxy/endpoint.
          // With no per-blog baseUrl, pin the provider's public default
          // (Anthropic SDK default: https://api.anthropic.com).
          baseUrl = perClient.baseUrl ?? undefined;
        } else {
          baseUrl = perClient.baseUrl ?? baseUrl;
        }
      }
    }
    return { client: this.getClient(clientKey ?? '', apiKey, baseUrl), model };
  }

  /** Lazy lookup avoids a static LlmModule → ClientConfigsModule → ClustersModule → LlmModule import cycle. */
  private settingsProvider: ClientSettings | null | undefined;

  private clientSettings(): ClientSettings | null {
    if (this.settingsProvider === undefined) {
      try {
        this.settingsProvider = this.moduleRef?.get(ClientSettings, { strict: false }) ?? null;
      } catch (e) {
        // Sentinel review: a lookup failure used to cache null silently,
        // permanently downgrading every client to the env ANTHROPIC_* key.
        // The null cache means this warning fires once per process.
        this.logger.warn(
          { err: (e as Error).message },
          'ClientSettings lookup failed; per-blog LLM config disabled for this process (all calls use env defaults)',
        );
        this.settingsProvider = null;
      }
    }
    return this.settingsProvider;
  }

  private getClient(cacheKey: string, apiKey: string | undefined, baseUrl: string | undefined): Anthropic {
    const cached = this.clients.get(cacheKey);
    if (cached && cached.apiKey === apiKey && cached.baseUrl === baseUrl) return cached.client;
    if (!apiKey) {
      throw new LlmNotConfiguredError('ANTHROPIC_API_KEY');
    }
    const client = new Anthropic({ apiKey, ...(baseUrl ? { baseURL: baseUrl } : {}) });
    this.clients.set(cacheKey, { apiKey, baseUrl, client });
    return client;
  }

  /**
   * Drafts an article from a bare request — full research tool loop
   * followed by the write phase, exactly the self-contained behavior this
   * method has always had. When the caller supplies a ResearchBundle from
   * this request's research phase (matching fingerprint+provider+model), the
   * adapter resumes at the write-from-ledger phase with the bundle's message
   * history instead: no tool loop, no claim-ledger extraction, and
   * result.usage covers only the write-phase calls (the research half was
   * accounted when the bundle was produced). The bundle gates are enforced
   * HERE, not just in the use case (sentinel review WARN 2026-10-27): a
   * direct adapter caller passing a bundle from a different request,
   * provider, or model gets it discarded with a warn — full research,
   * fail-safe. Bundles without a provider field (pre-discriminator disk
   * caches) are matched on fingerprint+model alone.
   */
  async draftArticle(request: DraftArticleRequest, bundle?: ResearchBundle): Promise<DraftArticleResult> {
    const system = buildSystemPrompt(request);
    const llm = await this.resolveLlm(request.clientKey);
    if (bundle) {
      const requestFingerprint = fingerprintResearchRequest(request);
      const providerMismatch = bundle.provider !== undefined && bundle.provider !== 'anthropic';
      const modelMismatch = bundle.model !== llm.model;
      const fingerprintMismatch = bundle.fingerprint !== requestFingerprint;
      if (!providerMismatch && !modelMismatch && !fingerprintMismatch) {
        return this.runWritePhase(system, this.stateFromBundle(bundle), llm);
      }
      const reason = providerMismatch
        ? 'provider does not match this adapter'
        : modelMismatch
          ? 'model does not match the configured model'
          : 'fingerprint does not match this request';
      this.logger.warn(
        {
          bundleProvider: bundle.provider ?? '(legacy: none)',
          bundleModel: bundle.model,
          configuredModel: llm.model,
          bundleFingerprint: bundle.fingerprint,
          requestFingerprint,
        },
        `Research bundle ${reason}; ignoring the bundle and re-running research`,
      );
    }
    return this.runDraftPipeline(system, buildResearchPhaseUserMessage(request.topic), request.requiredSources, llm);
  }

  /**
   * Research phase only (tool loop + claim-ledger extraction), returned as
   * a serializable ResearchBundle stamped with the request fingerprint and
   * the configured model. The write phase resumes from it via
   * draftArticle(request, bundle).
   */
  async research(request: DraftArticleRequest): Promise<ResearchBundle> {
    const system = buildSystemPrompt(request);
    const llm = await this.resolveLlm(request.clientKey);
    const state = await this.runResearchPhase(system, buildResearchPhaseUserMessage(request.topic), request.requiredSources, llm);
    return {
      fingerprint: fingerprintResearchRequest(request),
      provider: 'anthropic',
      model: llm.model,
      messages: state.messages,
      sources: Array.from(state.sources),
      evidence: Array.from(state.evidence, ([url, content]) => ({ url, content })),
      toolCalls: state.toolCalls,
      ...(state.claimLedger ? { claimLedger: state.claimLedger } : {}),
      researchSummary: state.researchSummary,
      ...(state.toolBudgetExhausted ? { toolBudgetExhausted: true } : {}),
      usage: { ...state.usage },
      createdAt: new Date().toISOString(),
    };
  }

  /** Rebuilds the in-memory pipeline state a write phase resumes from a persisted bundle needs. */
  private stateFromBundle(bundle: ResearchBundle): DraftPipelineState {
    return {
      messages: bundle.messages as Anthropic.Messages.MessageParam[],
      sources: new Set(bundle.sources),
      evidence: new Map(bundle.evidence.map((e) => [e.url, e.content])),
      toolCalls: [...bundle.toolCalls],
      claimLedger: bundle.claimLedger ? [...bundle.claimLedger] : null,
      researchSummary: bundle.researchSummary,
      toolBudgetExhausted: bundle.toolBudgetExhausted === true,
      // Write-phase usage only: the research half was accounted when the bundle was produced.
      usage: newUsageAccumulator(),
    };
  }

  /**
   * Rewrite loop (P3): same pipeline as draftArticle (including full
   * web_search access — some feedback, e.g. "not enough sources",
   * genuinely needs new research), seeded with the current article +
   * real score-derived feedback instead of a bare topic. Reuses
   * buildSystemPrompt(request) unchanged so persona/insights grounding
   * isn't lost while fixing metrics.
   */
  async reviseArticle(request: DraftArticleRequest, current: DraftArticleResult, feedback: string): Promise<DraftArticleResult> {
    const system = buildSystemPrompt(request);
    const llm = await this.resolveLlm(request.clientKey);
    return this.runDraftPipeline(system, buildRevisionResearchPhaseUserMessage(current, feedback), request.requiredSources, llm);
  }

  /**
   * Shared by draftArticle (bare request) and reviseArticle — the full
   * round-2 reordered pipeline (research → ledger → draft-from-ledger →
   * critique/envelope): the research phase, then the write phase on the
   * state the research produced. draftArticle with a matching
   * ResearchBundle skips straight to runWritePhase via stateFromBundle.
   * Only the starting user message differs between draft and revise.
   */
  private async runDraftPipeline(system: string, initialUserMessage: string, requiredSources: readonly string[] = [], llm: ResolvedLlm): Promise<DraftArticleResult> {
    const state = await this.runResearchPhase(system, initialUserMessage, requiredSources, llm);
    return this.runWritePhase(system, state, llm);
  }

  /**
   * Phases 1-2 of the reordered pipeline, RESEARCH ONLY:
   *   1. Tool loop: the model searches/fetches/computes and ends its turn
   *      without writing article text (its final text is a findings
   *      summary, not the draft).
   *   2. Claim-ledger pass: the disputable claims are extracted from the
   *      evidence as a structured, source-traced ledger.
   * Returns the accumulated pipeline state — message history (through the
   * ledger assistant turn), sources, evidence, tool-call record, ledger,
   * and usage. The write phase consumes it; research() serializes it into
   * a persistable ResearchBundle.
   */
  private async runResearchPhase(system: string, initialUserMessage: string, requiredSources: readonly string[] = [], llm: ResolvedLlm): Promise<DraftPipelineState> {
    const { client, model } = llm;
    const sources = new Set<string>();
    const evidence = new Map<string, string>();
    // Round-2 external review: every deterministic tool execution is
    // recorded so the claim-ledger validator can check derived claims
    // against ACTUAL tool outputs (code-written entries, not model re-typing).
    const toolCalls: Array<{ tool: string; input: Record<string, unknown>; output: string }> = [];
    const usage = newUsageAccumulator();

    let messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: initialUserMessage }];

    let response = await this.createMessage(client, model, system, messages, true);
    addUsage(usage, response);
    let turns = 0;
    // Set when the loop hits MAX_TOOL_LOOP_TURNS and the final answer is
    // forced (round-2 external review, 2026-10): exposed on the result as
    // `toolBudgetExhausted` so downstream can mark the draft for review.
    let toolBudgetExhausted = false;

    while (response.stop_reason === 'tool_use' && turns < MAX_TOOL_LOOP_TURNS) {
      turns++;
      messages = [...messages, { role: 'assistant', content: response.content }];

      const toolUseBlocks = response.content.filter(
        (block): block is Anthropic.Messages.ToolUseBlock => block.type === 'tool_use',
      );
      const toolResults = await Promise.all(toolUseBlocks.map((block) => this.executeTool(block, sources, evidence, toolCalls, requiredSources)));
      messages = [...messages, { role: 'user', content: toolResults }];

      response = await this.createMessage(client, model, system, messages, true);
      addUsage(usage, response);
    }

    if (response.stop_reason === 'tool_use') {
      this.logger.warn(
        { turns },
        'Hit MAX_TOOL_LOOP_TURNS while Claude still requested a search; forcing a final answer (tools still declared — the API requires it once history has tool blocks, and the loop no longer executes any tool_use Claude emits here)',
      );
      // Round-2 external review (2026-10): the forced fallback used to be
      // silent. Flag it on the result so downstream can mark the draft for
      // review instead of treating it as complete.
      toolBudgetExhausted = true;
      messages = [...messages, { role: 'assistant', content: response.content }];
      // Pair the deliberately-unexecuted tool_use IMMEDIATELY. A trailing
      // unpaired tool_use happened to be tolerated while nothing followed
      // it, but the moment any later message does (the nudge below, the
      // ledger pass), the API rejects the request with "invalid params,
      // tool call result does not follow tool call (2013)" (live 400,
      // 2026-10). The synthetic result also tells the model in-band to
      // stop calling tools.
      const skipped = syntheticResultsFor(response.content);
      if (skipped.length > 0) {
        messages = [...messages, { role: 'user', content: skipped }];
      }
      response = await this.createMessage(client, model, system, messages, false);
      addUsage(usage, response);
    }

    // Phase 1 final text is a RESEARCH SUMMARY, not the draft (round-2
    // reorder). Require that the model said SOMETHING — a turn that ends
    // with no text at all means the loop died — but the article itself
    // is written in phase 3, from the ledger.
    let researchSummary = this.extractText(response);
    if (!researchSummary) {
      // One explicit nudge when a run ends with no text. Real runs (notably
      // revising, which re-researches the feedback's demands and burns the
      // tool budget far more often) die here when the forced budget-exhausted
      // call comes back with ANOTHER tool_use instead of text — tools must
      // stay declared once the history has tool blocks, so Claude keeps
      // reaching for them. One explicit nudge recovers most of these; the
      // throw below carries stop_reason/turn diagnostics so the failure
      // mode is visible in the job log instead of a bare "no text content".
      this.logger.warn(
        { turns, stopReason: response.stop_reason, blockTypes: response.content.map((b) => b.type) },
        'Claude ended the tool loop with no text; nudging it to end the turn with its findings summary once',
      );
      // The API pairs every tool_use with a tool_result — including ones we
      // deliberately did not execute (see the forced-answer path above).
      // Append the textless turn, pair any tool_use it carries with a
      // synthetic result, and fold the nudge into the SAME user turn so
      // role alternation is preserved.
      messages = [
        ...messages,
        response.content.length > 0
          ? { role: 'assistant' as const, content: response.content }
          : { role: 'assistant' as const, content: '(Claude produced no output on this turn.)' },
        {
          role: 'user' as const,
          content:
            syntheticResultsFor(response.content).length > 0
              ? [...syntheticResultsFor(response.content), { type: 'text' as const, text: RESEARCH_PHASE_NUDGE_PROMPT }]
              : RESEARCH_PHASE_NUDGE_PROMPT,
        },
      ];
      response = await this.createMessage(client, model, system, messages, false);
      addUsage(usage, response);
      researchSummary = this.extractText(response);
    }
    if (!researchSummary) {
      // Retryable: a fresh step attempt starts a fresh conversation, which
      // can succeed where this one produced nothing but tool calls.
      throw new LlmError(
        `Claude returned no text content after the tool loop completed and a retry nudge ` +
          `(stop_reason=${response.stop_reason}, turns=${turns}).`,
        undefined,
        { retryable: true },
      );
    }

    // Bounded claim-ledger pass (Phase 3) — ONE non-tool call, same shape
    // as the critique pass, BEFORE it: extract the disputable claims the
    // writer may use, traced to sources with tiers. The parsed ledger is
    // injected into the critique prompt so the writer is constrained to
    // ledger facts. FAIL-OPEN: if the ledger is unparseable even after one
    // reprompt, log and continue without it — the draft still ships.
    messages = [...messages, { role: 'assistant', content: response.content }];
    messages = [...messages, { role: 'user', content: buildClaimLedgerPrompt() }];
    let ledgerResponse = await this.createMessage(client, model, system, messages, false);
    addUsage(usage, ledgerResponse);
    let claimLedger = parseClaimLedger(this.extractText(ledgerResponse));
    if (!claimLedger) {
      this.logger.warn('Claim-ledger output was not the required JSON array; reprompting once');
      messages = [...messages, { role: 'assistant', content: ledgerResponse.content }];
      messages = [...messages, { role: 'user', content: CLAIM_LEDGER_REPROMPT }];
      ledgerResponse = await this.createMessage(client, model, system, messages, false);
      addUsage(usage, ledgerResponse);
      claimLedger = parseClaimLedger(this.extractText(ledgerResponse));
    }
    if (!claimLedger) {
      this.logger.warn('Claim-ledger pass failed to produce a parseable ledger; continuing without it (fail-open)');
    }

    // Boundary between the halves: the returned history ends with the
    // ledger assistant turn — the write phase (or a resumed write phase
    // from a persisted bundle) appends the write prompt to it.
    messages = [...messages, { role: 'assistant', content: ledgerResponse.content }];
    return { messages, sources, evidence, toolCalls, claimLedger, researchSummary, toolBudgetExhausted, usage };
  }

  /**
   * Phases 3-4 of the reordered pipeline, WRITE ONLY, continuing from the
   * state the research phase produced (or a deserialized ResearchBundle,
   * so a failed write phase re-runs from persisted research without
   * re-running the tool loop):
   *   3. Write phase: the article is drafted FROM the verified claim
   *      ledger, with inline [cN] claim tags pairing each factual sentence
   *      to its ledger evidence. Without a ledger the fallback writes from
   *      the retrieved evidence and skips tagging.
   *   4. Critique/envelope pass: self-critique against the standards and
   *      output the structured JSON envelope, claim tags preserved.
   * The shipped body has the tags stripped; the tagged copy is returned as
   * `taggedBody` for the verifier.
   */
  private async runWritePhase(system: string, state: DraftPipelineState, llm: ResolvedLlm): Promise<DraftArticleResult> {
    const client = llm.client;
    const { model } = llm;
    const { sources, evidence, toolCalls, usage } = state;
    const claimLedger = state.claimLedger;
    const toolBudgetExhausted = state.toolBudgetExhausted;
    let messages = state.messages;

    messages = [
      ...messages,
      {
        role: 'user',
        content:
          claimLedger && claimLedger.length > 0
            ? buildDraftFromLedgerPrompt(claimLedger)
            : WRITE_PHASE_FALLBACK_PROMPT,
      },
    ];
    const draftResponse = await this.createMessage(client, model, system, messages, false);
    addUsage(usage, draftResponse);
    const draftText = this.extractText(draftResponse);
    if (!draftText) {
      throw new LlmError('Claude returned no article text in the write phase.', undefined, { retryable: true });
    }

    // Phase 4 — bounded self-critique-and-revise pass: same conversation, so
    // Claude still has the real search results, the ledger, and its own
    // draft in context. Its output is the required structured JSON envelope
    // (see drafting-prompts.ts) with the [cN] claim tags preserved, not
    // plain article text.
    messages = [...messages, { role: 'assistant', content: draftResponse.content }];
    messages = [...messages, { role: 'user', content: buildCritiqueAndRevisePrompt(claimLedger ?? undefined) }];
    let revision = await this.createMessage(client, model, system, messages, false);
    addUsage(usage, revision);
    let parsedEnvelope = parseDraftEnvelopeDetailed(this.extractText(revision));

    if (!parsedEnvelope.ok) {
      this.logger.warn(
        { issues: parsedEnvelope.issues },
        'Final-turn output was not the required JSON envelope; reprompting once with the specific validation failures',
      );
      messages = [...messages, { role: 'assistant', content: revision.content }];
      messages = [...messages, { role: 'user', content: buildEnvelopeReprompt(parsedEnvelope.issues) }];
      revision = await this.createMessage(client, model, system, messages, false);
      addUsage(usage, revision);
      parsedEnvelope = parseDraftEnvelopeDetailed(this.extractText(revision));
    }

    if (!parsedEnvelope.ok) {
      // Retryable: after the in-conversation corrective reprompt is spent,
      // only a fresh step attempt (new conversation) can produce a parseable
      // envelope — the job-level restart exists for exactly this case.
      throw new LlmError('Claude never produced a valid structured draft envelope, even after a corrective reprompt.', undefined, {
        retryable: true,
      });
    }
    const envelope = parsedEnvelope.envelope;
    // Strip the inline claim-id tags from the shipped body; keep the
    // tagged copy for the independent verifier (sentence↔evidence pairing).
    // Also drop a body-leading H1 that duplicates the title — ship/CMS
    // rendering prints the title H1 itself (live duplicate: bb4727bd).
    const hasClaimTags = envelope.body.match(CLAIM_ID_TAG_RE) !== null;
    const shippedBody = stripLeadingDuplicateH1(
      hasClaimTags ? stripClaimIdTags(envelope.body) : envelope.body,
      envelope.title,
    );

    return {
      ...envelope,
      body: shippedBody,
      ...(hasClaimTags ? { taggedBody: envelope.body } : {}),
      sources: Array.from(sources),
      ...(evidence.size > 0
        ? { searchEvidence: Array.from(evidence, ([url, content]) => ({ url, content })) }
        : {}),
      ...(claimLedger ? { claimLedger } : {}),
      ...(toolCalls.length > 0 ? { deterministicToolCalls: toolCalls } : {}),
      ...(toolBudgetExhausted ? { toolBudgetExhausted } : {}),
      usage,
    };
  }

  /** One plain-text completion: a single non-tool call in a fresh context (see LlmPort.completeText). */
  async completeText(prompt: string): Promise<{ text: string; usage: TokenUsage }> {
    const { client, model } = await this.resolveLlm();
    const usage = newUsageAccumulator();
    const response = await this.createMessage(client, model, undefined, [{ role: 'user', content: prompt }], false);
    addUsage(usage, response);
    return { text: this.extractText(response), usage };
  }

  /** One non-tool completion call scoring the 6 semantic EQ metrics (see llm-judge-schema.ts) — a single bounded call, not one per metric. */
  async judgeArticle(article: DraftArticleResult): Promise<LlmJudgeResult> {
    const { client, model } = await this.resolveLlm();
    const prompt = buildJudgePrompt(article);
    const usage = newUsageAccumulator();
    let messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: prompt }];

    let response = await this.createMessage(client, model, undefined, messages, false);
    addUsage(usage, response);
    let judged = parseLlmJudgeResponse(this.extractText(response));

    if (!judged) {
      this.logger.warn('Judge response was not the required JSON shape; reprompting once');
      messages = [...messages, { role: 'assistant', content: response.content }, { role: 'user', content: JUDGE_JSON_REPROMPT }];
      response = await this.createMessage(client, model, undefined, messages, false);
      addUsage(usage, response);
      judged = parseLlmJudgeResponse(this.extractText(response));
    }

    if (!judged) {
      throw new LlmError('Claude never produced a valid EQ-judge response, even after a corrective reprompt.', undefined, {
        retryable: true,
      });
    }
    return { ...judged, usage };
  }

  /**
   * Layer-3 independent per-claim verifier — one bounded non-tool call in a
   * FRESH message list (same shape as judgeArticle); the prompt carries the
   * article body, the claim ledger, and the evidence inline, so no drafting
   * context leaks in. The caller treats this as best-effort report-only: a
   * throw here must never fail the draft job.
   */
  async verifyClaims(
    body: string,
    claims: readonly VerifiedClaim[],
    evidence: ReadonlyArray<{ url: string; content: string }>,
  ): Promise<ClaimVerificationResult> {
    const { client, model } = await this.resolveLlm();
    const prompt = buildClaimVerificationPrompt(body, claims, evidence);
    const usage = newUsageAccumulator();
    let messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: prompt }];

    let response = await this.createMessage(client, model, undefined, messages, false);
    addUsage(usage, response);
    let verified = parseClaimVerificationResponse(this.extractText(response));

    if (!verified) {
      this.logger.warn('Claim-verification response was not the required JSON shape; reprompting once');
      messages = [...messages, { role: 'assistant', content: response.content }, { role: 'user', content: CLAIM_VERIFY_JSON_REPROMPT }];
      response = await this.createMessage(client, model, undefined, messages, false);
      addUsage(usage, response);
      verified = parseClaimVerificationResponse(this.extractText(response));
    }

    if (!verified) {
      throw new LlmError('Claude never produced a valid claim-verification response, even after a corrective reprompt.', undefined, {
        retryable: true,
      });
    }
    return { ...verified, usage };
  }

  /**
   * Targeted span repair — one bounded non-tool call in a FRESH message
   * list (same shape as verifyClaims): the prompt carries each flagged
   * sentence with its rule and conflicting evidence inline, so no drafting
   * context leaks in and the model cannot rewrite beyond the flagged
   * sentences (the caller splices by exact-sentence replacement). Throws
   * are the caller's to treat as best-effort fallback.
   */
  async repairSpans(units: readonly SpanRepairUnit[]): Promise<SpanRepairResult> {
    const { client, model } = await this.resolveLlm();
    const prompt = buildSpanRepairPrompt(units);
    const usage = newUsageAccumulator();
    let messages: Anthropic.Messages.MessageParam[] = [{ role: 'user', content: prompt }];

    let response = await this.createMessage(client, model, undefined, messages, false);
    addUsage(usage, response);
    let repairs = parseSpanRepairResponse(this.extractText(response));

    if (!repairs) {
      this.logger.warn('Span-repair response was not the required JSON shape; reprompting once');
      messages = [...messages, { role: 'assistant', content: response.content }, { role: 'user', content: SPAN_REPAIR_JSON_REPROMPT }];
      response = await this.createMessage(client, model, undefined, messages, false);
      addUsage(usage, response);
      repairs = parseSpanRepairResponse(this.extractText(response));
    }

    if (!repairs) {
      throw new LlmError('Claude never produced a valid span-repair response, even after a corrective reprompt.', undefined, {
        retryable: true,
      });
    }
    return { repairs, usage };
  }

  private extractText(response: Anthropic.Messages.Message): string {
    return response.content
      .filter((block): block is Anthropic.Messages.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n')
      .trim();
  }

  /**
   * The single chokepoint every Anthropic Messages API call flows through
   * (B1): wraps the raw call in retryWithBackoff (2 retries, exponential
   * backoff from EQ_LLM_CALL_RETRY_BASE_DELAY_MS) plus a per-call
   * AbortController timeout (EQ_LLM_CALL_TIMEOUT_MS, default 5 min). A
   * timeout aborts the request and surfaces as a retryable LlmError; a
   * provider error is classified by HTTP status (429/5xx/network retryable,
   * other 4xx not) so non-retryable request bugs fail fast instead of
   * burning backoff delays.
   */
  private async createMessage(
    client: Anthropic,
    model: string,
    system: string | undefined,
    messages: Anthropic.Messages.MessageParam[],
    allowSearch: boolean,
  ): Promise<Anthropic.Messages.Message> {
    return retryWithBackoff(
      () => this.createMessageOnce(client, model, system, messages, allowSearch),
      {
        retries: LLM_CALL_RETRIES,
        baseDelayMs: llmCallRetryBaseDelayMs(),
        isRetryable: (e) => (e instanceof LlmError ? e.retryable !== false : true),
        onRetry: (attempt, e) =>
          this.logger.warn(
            { attempt, err: (e as Error).message },
            'Anthropic Messages API call failed with a retryable error; retrying',
          ),
      },
    );
  }

  private async createMessageOnce(
    client: Anthropic,
    model: string,
    system: string | undefined,
    messages: Anthropic.Messages.MessageParam[],
    allowSearch: boolean,
  ): Promise<Anthropic.Messages.Message> {
    const controller = new AbortController();
    const timeoutMs = llmCallTimeoutMs();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await client.messages.create(
        {
          model,
          max_tokens: MAX_TOKENS,
          ...(system !== undefined ? { system } : {}),
          messages,
          // `tools` is declared whenever the model may search OR the history
          // already contains tool blocks (both are required by the API — see
          // historyHasToolBlocks). A "text-only" call after a real search must
          // still declare ALL the tools the history references — including
          // the deterministic tools and fetch_url, whose tool_use blocks can
          // sit in the same history.
          ...(allowSearch || historyHasToolBlocks(messages) ? { tools: ALL_TOOLS } : {}),
        },
        { signal: controller.signal },
      );
    } catch (e) {
      if (controller.signal.aborted) {
        throw new LlmError(`Anthropic Messages API call timed out after ${timeoutMs}ms and was aborted.`, e, {
          retryable: true,
        });
      }
      const statusCode = errorStatusCode(e);
      throw new LlmError(`Anthropic Messages API call failed: ${(e as Error).message}`, e, {
        ...(statusCode !== undefined ? { statusCode } : {}),
        retryable: isRetryableApiStatus(statusCode),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Executes one tool_use block. web_search hits the real WebSearchPort;
   * fetch_url retrieves a full page the session's search already surfaced
   * OR the assignment's REQUIRED SOURCES list names (both allowlist-guarded,
   * SSRF-safe); the deterministic tools
   * (convert_time/days_between/calc) execute locally with no network.
   * Everything the model requested is recorded in `sources`/`evidence` so
   * the downstream plagiarism/grounding gates see exactly what it saw.
   */
  private async executeTool(
    block: Anthropic.Messages.ToolUseBlock,
    sources: Set<string>,
    evidence: Map<string, string>,
    toolCalls?: Array<{ tool: string; input: Record<string, unknown>; output: string }>,
    requiredSources: readonly string[] = [],
  ): Promise<Anthropic.Messages.ToolResultBlockParam> {
    if (isDeterministicTool(block.name)) {
      const outcome = executeDeterministicTool(block.name, block.input);
      this.logger.info({ tool: block.name, input: block.input }, 'Deterministic tool executed for a draft');
      // Record successful executions for the claim-ledger validator —
      // derived ledger entries are written from THIS record in code.
      if (outcome.ok && toolCalls) {
        toolCalls.push({ tool: block.name, input: block.input as Record<string, unknown>, output: outcome.result });
      }
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        ...(outcome.ok ? { content: outcome.result } : { content: outcome.error, is_error: true }),
      };
    }
    if (block.name === FETCH_URL_TOOL_NAME) {
      return this.executeFetchUrl(block, evidence, requiredSources);
    }
    if (block.name !== SEARCH_TOOL_NAME) {
      return { type: 'tool_result', tool_use_id: block.id, content: `Unknown tool: ${block.name}`, is_error: true };
    }
    const input = block.input as { query?: unknown };
    const query = typeof input.query === 'string' ? input.query : '';
    if (!query) {
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: 'Missing or invalid "query" input.',
        is_error: true,
      };
    }
    try {
      const results = await this.webSearch.search(query);
      results.forEach((r) => {
        // Persist the cleaned URL (tracking-param dedupe, junk-domain
        // filter) — the raw URL still keys the evidence map below.
        recordRunSource(sources, r.url);
        // Retain the snippet the model was shown — the plagiarism gate
        // diffs the final draft against exactly this evidence.
        if (!evidence.has(r.url)) evidence.set(r.url, r.content);
      });
      this.logger.info({ query, resultCount: results.length }, 'Web search executed for a draft');
      return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(results) };
    } catch (e) {
      this.logger.warn(
        { query, err: (e as Error).message },
        'Web search failed during drafting; reporting to Claude as a tool error, not silently swallowing it',
      );
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: `Search failed: ${(e as Error).message}`,
        is_error: true,
      };
    }
  }

  /**
   * Executes a fetch_url tool_use: the URL must exactly match (after
   * normalization) one the session's web_search already surfaced OR one the
   * assignment's REQUIRED SOURCES list names — the SSRF allowlist (see
   * fetch-url-content.ts; private/loopback protections apply to required
   * sources too). Allowed fetches are recorded in `evidence` exactly like
   * search snippets, so the plagiarism gate also covers fetched pages.
   * Failures come back as tool_result errors, never throw.
   */
  private async executeFetchUrl(
    block: Anthropic.Messages.ToolUseBlock,
    evidence: Map<string, string>,
    requiredSources: readonly string[] = [],
  ): Promise<Anthropic.Messages.ToolResultBlockParam> {
    const input = block.input as { url?: unknown };
    const url = typeof input.url === 'string' ? input.url.trim() : '';
    if (!url) {
      return { type: 'tool_result', tool_use_id: block.id, content: 'Missing or invalid "url" input.', is_error: true };
    }
    if (!isFetchAllowed(url, [...evidence.keys(), ...requiredSources])) {
      this.logger.info({ url }, 'fetch_url rejected — URL in neither this session\'s search results nor the assignment\'s required sources');
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: 'URL was in neither this session\'s web_search results nor the assignment\'s REQUIRED SOURCES list; only those URLs may be fetched.',
        is_error: true,
      };
    }
    const outcome = await fetchAndExtract(url);
    if (!outcome.ok) {
      this.logger.info({ url, err: outcome.error }, 'fetch_url failed; reporting to Claude as a tool error');
      return { type: 'tool_result', tool_use_id: block.id, content: outcome.error, is_error: true };
    }
    // Retain the fetched text — the plagiarism gate diffs the final draft
    // against exactly this evidence.
    if (!evidence.has(url)) evidence.set(url, outcome.text);
    this.logger.info(
      { url, chars: outcome.text.length, truncated: outcome.truncated },
      'fetch_url retrieved a full page for a draft',
    );
    const note = outcome.truncated ? '\n\n[Content truncated — only the first portion was retrieved.]' : '';
    return { type: 'tool_result', tool_use_id: block.id, content: outcome.text + note };
  }
}

/** The client + model one pipeline run uses, resolved from the request's client config over the env defaults. */
interface ResolvedLlm {
  client: Anthropic;
  model: string;
}
