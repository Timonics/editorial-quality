import type { ResearchBundle } from '../research-bundle';
import type { SerpLandscape } from '../../../seo/domain/serp-landscape';
import type { VoiceTargets } from '../../../persona/domain/voice-targets';

export const LLM_PORT = Symbol('LLM_PORT');

/** Real token usage, summed across every API call a single draftArticle/reviseArticle/judgeArticle invocation made (the tool loop can be several calls, not just one) — the basis for P4's real cost benchmarking. */
export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface DraftArticleRequest {
  readonly topic: string;
  /** The real publication this is for, e.g. "example.com" — known context, not invented. */
  readonly site: string;
  /**
   * The clientKey (blog/site) this draft is for, e.g. "vt". When set, the LLM
   * adapter resolves that client's own LLM config (key/model/baseUrl stored via
   * setClientLlmConfig) over the ANTHROPIC_* env defaults. Omit for the env
   * default — CLI paths and scoring/judge calls have no client context.
   */
  readonly clientKey?: string;
  /** From GetWriterPersonaUseCase — natural-language voice description, not the raw vector. */
  readonly personaDescription: string;
  // ---- Optional per-writer measured signals (persona-derived). All are
  // computed by GetWriterPersonaUseCase from the writer's real corpus;
  // `buildSystemPrompt` renders each as a tendency, never a requirement,
  // and every one degrades to a safe generic line when omitted. Grouped
  // here (Sentinel NIT) so the measured-signal block reads as one unit,
  // ordered the way the prompt renders them.
  /**
   * Per-writer em-dash density (em-dashes per 200 words) computed from the
   * writer's corpus by GetWriterPersonaUseCase (Ticket 4). When omitted,
   * `buildSystemPrompt` falls back to the DEFAULT_EM_DASH_DENSITY constant
   * and produces the flat cap of 2. When supplied, the cap scales with the
   * writer's natural usage — a writer who already uses em-dashes liberally
   * gets a higher cap than one who avoids them. Subject to the global
   * CADENCE_EM_DASH_CEILING so no writer can exceed the hard ceiling.
   */
  readonly emDashDensityPer200Words?: number;
  /**
   * Per-writer external-link habit (outbound links per article), from
   * GetWriterPersonaUseCase. Soft signal only: `buildSystemPrompt`
   * renders it as a tendency ("this writer averages ~N external
   * links"), never a requirement — an article with no external links is
   * always acceptable. Omit or pass null when the persona doesn't have
   * a trustworthy number; the prompt falls back to a generic line.
   */
  readonly externalLinksPerArticle?: number | null;
  /**
   * The writer's measured voice targets in raw units (avg words per
   * sentence, questions per 200 words, ...) computed from their corpus by
   * GetWriterPersonaUseCase. When supplied, `buildSystemPrompt` renders a
   * MEASURED VOICE TARGETS block next to the prose persona description so
   * the model aims at this writer's real numbers. Omit when the caller
   * has no persona (the block simply doesn't render).
   */
  readonly voiceTargets?: VoiceTargets;
  /**
   * The real calendar date this draft run started, ISO 8601 (YYYY-MM-DD).
   * Set by the draft use case from the wall clock so `buildSystemPrompt`
   * can pin the model's "today" — without it the model free-styles
   * relative framings ("as of mid-October", "six weeks out") that drift
   * from the actual run date and read as hallucinations to a reviewer
   * (observed on real drafts, 2026-10). REQUIRED: every caller must
   * supply the run date; the sentinel review flagged an optional date
   * anchor as an accuracy hazard (model does its own silent "today").
   */
  readonly asOfDate: string;
  /**
   * Pre-verified key facts/constraints about the topic (from the assignment
   * brief upstream), rendered into the prompt as GROUND TRUTH the model must
   * not contradict or try to "correct" (2026-10 round-2 external review:
   * the prompt referenced facts the request never carried — a dangling
   * instruction the model could only ignore). Optional: when omitted, the
   * prompt falls back to a generic line requiring every fact to come from
   * the model's own research.
   */
  readonly verifiedFacts?: readonly string[];
  /**
   * Operator-vetted source URLs extracted from the assignment brief
   * (Source:/"External links (exact):" lines). When present, the prompt
   * lists them as REQUIRED SOURCES and overrides the retrieval-only link
   * rule for exactly these URLs: the model may link them without having
   * retrieved them itself (fetching to quote accurately is welcome), but
   * may not substitute a different source for the claims they support.
   */
  readonly requiredSources?: readonly string[];
  /**
   * The operator-supplied target query this draft should rank for
   * (Mechanism A). Optional end-to-end: when absent the SEARCH RELEVANCE
   * prompt line renders exactly as before and no SEO coverage metrics
   * exist. When present, `serpLandscape` carries the measured live-SERP
   * evidence for it.
   */
  readonly targetQuery?: string;
  /**
   * Supporting keywords for the target query (Mechanism A2) — long-tail
   * variants the draft should also cover where they genuinely fit. Each
   * gets its own SERP measured (best-effort) pre-draft and its
   * subtopics/entities merged into `serpLandscape`; coverage is scored
   * as `secondary_keyword_coverage`. Omit for a single-keyword job —
   * everything degrades to the pre-A2 behavior.
   */
  readonly secondaryQueries?: readonly string[];
  /**
   * The measured SERP landscape for `targetQuery` (top-ranking pages'
   * mechanically extracted headings/subtopics/entities), built pre-draft
   * by the SerpLandscapeBuilder and cached as a per-job artifact. The
   * prompt's TARGET QUERY + SERP LANDSCAPE block renders from this —
   * measured evidence, never model-claimed. Absent when the build failed
   * or no target query was given; the prompt then falls back to the
   * generic guidance. `null` explicitly records "measurement was
   * attempted and failed" — the prompt arm and the scoring layer treat
   * it the same as absent.
   */
  readonly serpLandscape?: SerpLandscape | null;
  /**
   * The client tools this provider's adapter actually registers (e.g.
   * ["web_search", "fetch_url", "convert_time", "days_between", "calc"]).
   * When provided, `buildSystemPrompt` renders the research-protocol and
   * time/arithmetic-discipline lines naming exactly these tools — the
   * round-2 external review flagged that the prompt hardcoded a tool list
   * an adapter might not register, leaving the model instructed to call
   * tools it doesn't have. When omitted, the prompt keeps the historical
   * default text (full tool set) for back-compat.
   */
  readonly availableTools?: readonly string[];
}

export type SourceTier = 'primary' | 'secondary' | 'aggregator';

/**
 * One entry of the Phase-3 claim ledger — a disputable factual claim the
 * writer extracted from its own research evidence after the tool loop,
 * with the source it traces to and how it was established. `derived` is
 * true ONLY for values computed via the deterministic tools (time
 * conversions, durations, arithmetic) — never for claims taken directly
 * from a source. Phase 4 verifies the article body's numbers are a
 * subset of this ledger.
 *
 * Round-2 external review (2026-10): `quote` and `status` were added so
 * the ledger is checkable by an independent verifier instead of
 * self-attested — the quote is the ~25-word source passage the claim
 * rests on (null only for derived claims, which have no source passage),
 * and status is the claim's epistemic strength. claim-ledger-validation.ts
 * enforces both against the retrieved evidence in code.
 */
export interface VerifiedClaim {
  readonly id: string;
  readonly claim: string;
  readonly source_url: string;
  readonly tier: SourceTier;
  /** Publication date of the source (YYYY-MM-DD), or null when unknown. */
  readonly source_date: string | null;
  readonly derived: boolean;
  /**
   * The source passage (about 25 words) the claim rests on — the exact
   * text from the retrieved page/snippet a verifier should match the
   * claim against. null only for derived claims.
   */
  readonly quote: string | null;
  /** 'confirmed' (traces to a primary source) or 'reported' (everything else). */
  readonly status: 'confirmed' | 'reported';
}

export interface DraftArticleResult {
  readonly title: string;
  readonly excerpt: string;
  readonly body: string;
  /**
   * Round-2 external review: the pre-publication body WITH its inline [cN]
   * claim tags intact. The adapters strip the tags from `body` (what ships)
   * but keep this copy so the independent verifier can pair each sentence
   * with its ledger evidence mechanically. Absent when the pipeline that
   * produced the result had no tagging step.
   */
  readonly taggedBody?: string;
  readonly metadata: {
    readonly metaDescription: string;
    readonly tags: string[];
  };
  /** Real source URLs the model's web search actually surfaced — empty if it didn't search, never fabricated. */
  readonly sources: string[];
  /**
   * The actual search-result snippets the model was shown during its
   * tool loop (url + content), retained verbatim from the WebSearchPort
   * responses. The plagiarism gate (plagiarism-check.ts) diffs the draft
   * against this evidence to catch verbatim copying; it is never
   * fabricated and omitted entirely when the model never searched.
   */
  readonly searchEvidence?: ReadonlyArray<{ url: string; content: string }>;
  /**
   * Claims the model itself flagged as uncertain during drafting ({claim,
   * reason}) — the review-directed escape hatch so the writer lists what it
   * could not verify instead of guessing. Surfaced as a job warning for
   * human review. Absent/empty when the model flagged nothing.
   */
  readonly unresolved?: ReadonlyArray<{ readonly claim: string; readonly reason: string }>;
  /**
   * Phase-3 claim ledger: the bounded structured extraction pass that runs
   * after the tool loop and before the critique pass — the disputable
   * claims the writer may use, each traced to a source with its tier.
   * Absent when the ledger pass failed even after its reprompt (fail-open:
   * the draft still ships, just without the ledger constraint). Report-only
   * today; Phase 4's consistency-check.ts diffs the body's numbers/quotes/
   * links against this ledger plus the raw evidence (report-only too).
   */
  readonly claimLedger?: readonly VerifiedClaim[];
  /**
   * Set by an adapter when the client-side tool loop hit MAX_TOOL_LOOP_TURNS
   * and the final answer was FORCED without executing the tool calls the
   * model still wanted (2026-10 round-2 external review: the fallback used
   * to be silent, so a draft produced on an exhausted budget was
   * indistinguishable from a complete one). Callers may surface this as a
   * review flag; absent means the loop ended normally.
   */
  readonly toolBudgetExhausted?: boolean;
  /**
   * Round-2 external review (2026-10): every deterministic-tool execution
   * (convert_time/days_between/calc) the adapter ran for this draft, with
   * the exact input and output. Code — not the model — writes the derived
   * ledger entries from this record (see buildDerivedLedgerEntries in
   * claim-ledger-validation.ts) and validateClaimLedger checks the model's
   * derived:true claims against it. Absent when no deterministic tool ran.
   */
  readonly deterministicToolCalls?: ReadonlyArray<{
    readonly tool: string;
    readonly input: Record<string, unknown>;
    readonly output: string;
  }>;
  /**
   * Round-2 external review: outcome of the claim-ledger validation pass
   * (claim-ledger-validation.ts). 'ok' = ledger present and passed code
   * validation; 'ledger_missing' = the ledger pass failed even after its
   * reprompt; 'validation_failed' = high-severity findings (unknown source
   * URLs, derived claims without a matching tool call, bad dates, etc.).
   * Anything other than 'ok' routes the piece to human review — the draft
   * still ships (the job must not crash), but the operator sees why the
   * ledger cannot be trusted.
   */
  readonly ledgerStatus?: 'ok' | 'ledger_missing' | 'validation_failed';
  /** Summed across every call this draft/revise actually made (tool loop + critique pass + any reprompt). Undefined for a real published article being scored (see ScorableArticle) — it was never drafted, so there's no LLM usage to report. */
  readonly usage?: TokenUsage;
}

/**
 * The 6 EQ metrics that need real semantic judgment (P3 scoring —
 * see src/scoring/domain/llm-judge-schema.ts for the prompt/parsing
 * logic that produces this). Declared here, not in scoring/, so
 * LlmPort's contract has no dependency on the scoring module —
 * scoring depends on drafting for LLM access, not the other way
 * around. All scores are 0-100, higher always better, including
 * unsupportedStatistics/unsupportedCitations (deliberately — see
 * llm-judge-schema.ts).
 */
export interface LlmJudgeResult {
  readonly numericConsistency: {
    readonly score: number;
    readonly conflicts: Array<{ claimA: string; claimB: string; explanation: string }>;
  };
  readonly headlineBodyAlignment: { readonly score: number; readonly explanation: string };
  readonly unsupportedStatistics: {
    readonly score: number;
    readonly flagged: Array<{ statistic: string; reason: string }>;
  };
  /** Named sources (a book, report, study, documentary) that read as specific/checkable but aren't backed by any of this article's own real sources — see llm-judge-schema.ts's doc comment for what this can and can't actually verify. */
  readonly unsupportedCitations: {
    readonly score: number;
    readonly flagged: Array<{ citation: string; reason: string }>;
  };
  readonly titleQuality: { readonly score: number; readonly explanation: string };
  readonly excerptQuality: { readonly score: number; readonly explanation: string };
  readonly usage: TokenUsage;
}

export type ClaimVerdict = 'supported' | 'contradicted' | 'unsupported';

/**
 * One per-claim verdict from the independent verifier (Phase 4). The
 * verdict set is deliberately coarse: "unsupported" replaces the old
 * "unverifiable" and means "no retrieved snippet covers this claim" — it
 * is a grounding verdict, not a truth verdict.
 */
export interface ClaimVerdictEntry {
  readonly claim: string;
  readonly verdict: ClaimVerdict;
  /** The evidence URL that supports or contradicts the claim; null when no snippet covers it. */
  readonly evidenceUrl: string | null;
  readonly note?: string;
}

/**
 * Result of the Layer-3 claim-verification pass — one bounded non-tool LLM
 * call, run in a FRESH context (the prompt carries the article body, the
 * claim ledger, and the evidence snippets inline — nothing from the
 * drafting conversation leaks in), that diffs the draft's disputable claims
 * against the exact search evidence the drafter was shown. Report-only for
 * the job warning; the per-claim verdicts ALSO feed targeted rewrite
 * feedback (buildClaimRevisionFeedback) when rewrites remain. See
 * claim-verification.ts for what each verdict can and cannot mean —
 * especially that "unsupported" means "not covered by this article's
 * own research", not "false".
 */
export interface ClaimVerificationResult {
  /** One verdict per disputable claim in the draft (capped at 20). */
  readonly verdicts: readonly ClaimVerdictEntry[];
  /** Pairs of article statements that cannot both be true as written. */
  readonly internalContradictions: ReadonlyArray<{ claimA: string; claimB: string; explanation: string }>;
  /** Places where the article says a source claims X but the source's snippet says Y. */
  readonly misrepresentations: ReadonlyArray<{ sourceUrl: string; articleSays: string; sourceSays: string }>;
  readonly usage?: TokenUsage;
}

export type SpanRepairKind = 'plagiarism' | 'contradicted_claim' | 'unretrieved_link';

/**
 * One targeted repair unit (span-repair.ts): a single draft sentence that
 * a verification layer flagged, with the paragraph context, the rule it
 * violates, and the evidence it conflicts with. The repair model returns
 * replacement text per unit; code splices it back deterministically — the
 * model never receives or emits the whole article.
 */
export interface SpanRepairUnit {
  readonly kind: SpanRepairKind;
  /** The exact draft sentence to replace. */
  readonly sentence: string;
  /** The paragraph the sentence sits in (context for the repair model). */
  readonly paragraph: string;
  /** Model-facing instruction fixing exactly the violated rule. */
  readonly rule: string;
  /** The evidence the sentence conflicts with, when applicable. */
  readonly conflictingEvidence: string | null;
}

export interface SpanRepairResult {
  /** One replacement per unit index; absent indices = model declined to repair. */
  readonly repairs: ReadonlyArray<{ readonly index: number; readonly replacement: string }>;
  readonly usage?: TokenUsage;
}

/**
 * The LLM used to draft (and judge) articles. Deliberately
 * provider-agnostic: nothing about a specific model, prompt format, or
 * tool-calling convention appears here — an implementation is free to
 * research the topic however it wants (Claude's adapter uses its
 * native hosted web_search tool; a future provider without one would
 * need its own strategy, e.g. a separate search API), as long as it
 * returns real article text and real sources.
 *
 * To add a new provider: implement this interface (see
 * AnthropicLlmAdapter for the shape), register it as a provider in
 * DraftingModule, add a case for it in LLM_PORT's factory, and add its
 * name to the LLM_PROVIDER env var's zod enum. Switching which one is
 * active is then a config change (LLM_PROVIDER), not a code change.
 */
export interface LlmPort {
  /**
   * Drafts an article from a bare request — or, when a ResearchBundle from
   * this request's research phase is supplied, resumes at the
   * write-from-ledger phase using the bundle's message history, skipping the
   * research tool loop entirely. Implementations MUST gate bundle reuse
   * themselves — the bundle's request fingerprint, provider, and model must
   * all match the supplied request / this adapter, otherwise the bundle is
   * discarded (with a warn) and the full pipeline runs; a mismatched bundle
   * must never drive the write phase (sentinel review WARN 2026-10-27).
   * Omitting the bundle is exactly the self-contained call: full research
   * followed by the write phase, with result.usage covering both.
   */
  draftArticle(request: DraftArticleRequest, bundle?: ResearchBundle): Promise<DraftArticleResult>;
  /**
   * Research phase only (tool loop + claim-ledger extraction), returned as
   * a serializable ResearchBundle so the caller can persist it per job and
   * resume the write phase later via draftArticle(request, bundle) — a
   * write-phase failure then reuses the completed research instead of
   * re-running the tool loop. Optional so existing implementations and
   * test mocks don't break: callers without it keep the self-contained
   * draftArticle(request) behavior.
   */
  research?(request: DraftArticleRequest): Promise<ResearchBundle>;
  /** One combined call scoring the 6 semantic EQ metrics — see LlmJudgeResult. */
  judgeArticle(article: DraftArticleResult): Promise<LlmJudgeResult>;
  /**
   * Revises a draft that failed the EQ threshold (P3 rewrite loop).
   * Takes the SAME `request` the original draft used — not just the
   * current article + feedback — so persona/insights grounding isn't
   * lost during revision (fixing metrics shouldn't mean drifting away
   * from the writer's voice). Has the same web_search capability as
   * draftArticle, since some feedback (e.g. "not enough sources")
   * genuinely needs new research, not just rephrasing what's already there.
   */
  reviseArticle(request: DraftArticleRequest, current: DraftArticleResult, feedback: string): Promise<DraftArticleResult>;
  /**
   * One plain-text completion: a single bounded call in a fresh context, no tools
   * and no retries beyond the adapter's own (optional so existing implementations
   * and test mocks don't break). Used for small jobs such as naming a cluster's
   * topic; callers must treat it as best-effort.
   */
  completeText?(prompt: string): Promise<{ text: string; usage: TokenUsage }>;
  /**
   * Layer-3 fact-check pass (optional so existing implementations and test
   * mocks don't break): an INDEPENDENT per-claim verifier — one bounded
   * non-tool call in a fresh context (article body, claim ledger, and
   * evidence all inline in the prompt), returning one verdict per
   * disputable claim. Implementations should follow the judgeArticle
   * pattern (zod-parsed JSON, one corrective reprompt). Callers must treat
   * this as best-effort: a failure here must never fail the draft job.
   */
  verifyClaims?(
    body: string,
    claims: readonly VerifiedClaim[],
    evidence: ReadonlyArray<{ url: string; content: string }>,
  ): Promise<ClaimVerificationResult>;
  /**
   * Targeted span repair (optional so existing implementations and test
   * mocks don't break): ONE bounded non-tool call in a fresh context that
   * receives flagged sentences from the verification layers (verbatim
   * plagiarism spans, contradicted claims, unretrieved citation links)
   * and returns replacement text per unit. The caller splices the
   * replacements back deterministically and re-checks; the model never
   * sees or emits the whole article. Implementations should follow the
   * judgeArticle pattern (zod-parsed JSON via parseSpanRepairResponse, one
   * corrective reprompt with SPAN_REPAIR_JSON_REPROMPT). Callers must
   * treat this as best-effort: a failure here falls back to the existing
   * rewrite-feedback path and must never fail the draft job.
   */
  repairSpans?(units: readonly SpanRepairUnit[]): Promise<SpanRepairResult>;
}
