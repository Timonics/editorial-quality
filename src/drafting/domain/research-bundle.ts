/**
 * ResearchBundle — the serializable output of the LLM pipeline's research
 * half (tool loop + claim-ledger extraction), captured so a failed write
 * phase can resume from it instead of re-running the research tool loop.
 *
 * The LLM pipeline runs in two halves (see the adapters' runResearchPhase /
 * runWritePhase): research accumulates the provider message history, the
 * retrieved sources, the evidence map, the deterministic tool-call record,
 * and the parsed claim ledger — all fully JSON-serializable. Persisting
 * that half per draft job means a B2 step restart or a B3 pipeline attempt
 * that fails mid-write reuses the completed research: the adapter resumes
 * at the write-from-ledger phase with `messages` as the conversation. Only
 * a changed request fingerprint (never within one job) or an expired/
 * evicted bundle triggers fresh research.
 *
 * `messages` is deliberately `unknown[]`: the bundle is provider-agnostic
 * at the port level — an Anthropic adapter stores Anthropic MessageParam[]
 * blocks, an OpenRouter adapter stores OpenAI ChatCompletionMessageParam[]
 * blocks, and each adapter only ever consumes bundles it produced itself
 * (same job, same provider config).
 */
import { createHash } from 'node:crypto';
import type { DraftArticleRequest, TokenUsage, VerifiedClaim } from './ports/llm.port';

export interface ResearchBundle {
  /** sha256 over the request fingerprint inputs (see fingerprintResearchRequest) — reuse is allowed only when it matches. */
  readonly fingerprint: string;
  /** The provider model the research ran on — a bundle from a different model is ignored (full re-research). */
  readonly model: string;
  /**
   * Provider discriminator — which adapter's message format `messages` is in
   * (e.g. 'anthropic'). Consumption matches on BOTH provider and model: two
   * providers can share a model string, and the wrong format would fail to
   * parse mid-write. Bundles without this field (pre-discriminator disk
   * caches) fall back to the model match alone (sentinel NIT 2026-10-27).
   */
  readonly provider?: string;
  /** Provider-specific conversation through the claim-ledger pass; the write phase continues from here. */
  readonly messages: unknown[];
  /** Cleaned source URLs the research actually retrieved. */
  readonly sources: string[];
  /** The evidence snippets the model was shown (url + content) — the plagiarism/grounding gates diff against exactly this. */
  readonly evidence: ReadonlyArray<{ url: string; content: string }>;
  /** Every deterministic-tool execution (convert_time/days_between/calc) recorded during research. */
  readonly toolCalls: ReadonlyArray<{ tool: string; input: Record<string, unknown>; output: string }>;
  /** The parsed claim ledger from the extraction pass; absent when the pass failed even after its reprompt (fail-open). */
  readonly claimLedger?: readonly VerifiedClaim[];
  /** The model's findings summary ending the research tool loop. */
  readonly researchSummary: string;
  /** True when the research tool loop hit MAX_TOOL_LOOP_TURNS and the final answer was forced — carried onto the resumed result. */
  readonly toolBudgetExhausted?: boolean;
  /** Tokens spent on the research half alone; the write phase's result.usage covers only its own calls when resumed from a bundle. */
  readonly usage?: TokenUsage;
  /** ISO timestamp the bundle was created — the disk cache rejects bundles older than EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS. */
  readonly createdAt: string;
}

/**
 * Deterministic JSON stringify with recursively sorted object keys, so the
 * fingerprint hash does not depend on property insertion order.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Request fingerprint for research reuse: sha256 over the inputs whose
 * change would make prior research stale — the publication, the topic, and
 * the brief's pre-verified facts and required source URLs. Deliberately
 * excludes volatile framing (asOfDate, insights wording): a job restarted
 * across a day boundary still deserves its completed research. The model
 * is also excluded: bundle reuse across a model/provider switch is refused
 * by the adapter itself (bundle provider+model vs configured provider+model),
 * which can re-research internally, and this hash stays computable by callers
 * that don't know the configured model. `DraftArticleRequest` has no
 * writerSlug field — artifacts are keyed by jobId, so writer identity never
 * collides across jobs anyway.
 *
 * Only the four primitive/array fields below are hashed; stableStringify
 * collapses anything non-serializable to 'null', which is collision-safe
 * precisely because the payload is restricted to these known fields. Any
 * future field addition must be a plain string or an array of strings, or
 * the fingerprint gains collision-bait (sentinel NIT 2026-10-27).
 */
export type ResearchFingerprintInput = Pick<
  DraftArticleRequest,
  'site' | 'topic' | 'verifiedFacts' | 'requiredSources'
>;

export function fingerprintResearchRequest(req: ResearchFingerprintInput): string {
  return createHash('sha256')
    .update(
      stableStringify({
        site: req.site,
        topic: req.topic,
        verifiedFacts: [...(req.verifiedFacts ?? [])].sort(),
        requiredSources: [...(req.requiredSources ?? [])].sort(),
      }),
    )
    .digest('hex');
}

/**
 * Disk-cache TTL for persisted research bundles
 * (EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS, default 24h). Read via process.env
 * like the retry knobs in common/pipeline-retry-policy.ts — this is a
 * fault-tolerance knob, not app configuration. The in-memory per-job slot
 * is cleared when the job finishes either way; the TTL only bounds the
 * best-effort disk mirror (~/.eq-ce/cache/drafts).
 */
export function researchCacheTtlHours(): number {
  const raw = process.env.EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS;
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 24;
}
