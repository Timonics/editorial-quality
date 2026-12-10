import type { DraftArticleResult, TokenUsage } from '../../../drafting/domain/ports/llm.port';
import type { CadenceTargets } from '../cadence-targets';
import type { SerpLandscape } from '../../../seo/domain/serp-landscape';

export const SCORING_PORT = Symbol('SCORING_PORT');

/**
 * What can be scored — the DraftArticleResult shape plus optional scoring
 * context, not a duplicate field list: a freshly-drafted article and a real
 * published Calliope article (title/excerpt/content/tags all exist directly on
 * Calliope's article) are structurally identical for scoring purposes, so both
 * flow through the same port, no separate code path. Named separately from
 * DraftArticleResult in scoring's own domain since not every scored article
 * was necessarily "drafted" (see the Phase 2 site-threshold calibration use
 * case, which scores real published articles).
 *
 * `site` is optional scoring context: the publication this article is for
 * ("example.com"). The draft pipeline always supplies it (DraftArticleUseCase
 * passes the run's site on every scoreArticle call); site-threshold
 * calibration, which scores a general population sample, may omit it.
 * Currently consumed only by the external_link_count metric (batch B4) to
 * exclude the blog's own host from the outbound-link count — when absent,
 * every absolute http(s) link counts as external.
 */
export type ScorableArticle = DraftArticleResult & {
  readonly site?: string;
};

export type MetricCategory =
  | 'ACCURACY'
  | 'CLARITY_READABILITY'
  | 'STRUCTURE_FLOW'
  | 'SOURCES_EVIDENCE'
  | 'EDITORIAL'
  | 'SEO';

/**
 * Optional SEO scoring context (Mechanism A): the operator-supplied
 * target query plus the measured SERP landscape built for it pre-draft
 * (see seo/domain/serp-landscape.ts). Carried on scoreArticle's OPTIONS,
 * not on ScorableArticle, keeping the `site?`-on-article pattern intact:
 * context that identifies the article (site) stays on the article;
 * context that parameterizes THIS scoring run (cadence, seo) rides
 * options. When omitted or null, computeSeoMetrics returns [] and
 * scoring is exactly the pre-Mechanism-A behavior — site-threshold
 * calibration (which scores real published articles that never had a
 * target query) is unaffected by construction.
 */
export interface SeoScoringContext {
  readonly targetQuery: string;
  /** Supporting keywords (Mechanism A2) — measured for their own SERPs, merged into the landscape, and coverage-checked against the draft. Empty for single-keyword jobs. */
  readonly secondaryQueries?: readonly string[];
  /** null when the pre-draft landscape build failed — query metrics still compute, serp_subtopic_coverage is omitted. */
  readonly serpLandscape: SerpLandscape | null;
}

export interface MetricResult {
  readonly name: string;
  readonly category: MetricCategory;
  readonly rawValue: number;
  /** Always 0-100, higher is always better — including unsupported_statistic_penalty, deliberately kept on the same polarity as every other metric (see llm-judge-schema.ts). */
  readonly normalizedScore: number;
}

/**
 * A single pass-bar failure — describes one mechanical-cadence rule that
 * the draft violated, so the rewrite loop (and the operator dashboard
 * via Ticket 6) can show the operator exactly which rules are failing
 * and what to fix. The `metric` field is the MetricResult.name (e.g.
 * 'paragraph_balance_cv'); `reason` is the human-readable explanation;
 * `observedValue` is the rawValue of the failing metric (so the
 * dashboard can show "paragraph_balance_cv = 0.05, target 0.3-0.7").
 */
export interface PassBarFailure {
  readonly metric: string;
  readonly reason: string;
  readonly observedValue: number;
}

/**
 * The combined pass-bar verdict for a scored article. `pass` is the
 * boolean summary; `failures` is empty on pass, populated on fail. The
 * pass-bar runs BEFORE the overall score is finalized — if `pass === false`,
 * LocalEqScoringAdapter clamps `overallScore` to 0 regardless of how
 * good the other metrics are, because a draft with uniform-paragraph AI
 * voice hallmarks is not shippable even if every other dimension scores
 * 100. This is a hard pre-flight gate, not a soft signal.
 *
 * `missingMetrics` lists every CADENCE_PASS_BAR_METRICS entry that was
 * NOT present in the metrics array. If non-empty, the gate has been
 * SILENTLY DISABLED for those rules — the dashboard surfaces this to the
 * operator (and the computePassBar function logs a warning) so a refactor
 * that drops a required metric is visible, not invisible. Sentinel review
 * caught this — see the comment on computePassBar for the contract.
 */
export interface PassBarResult {
  readonly pass: boolean;
  readonly failures: readonly PassBarFailure[];
  readonly missingMetrics: readonly string[];
}

export interface ArticleScore {
  readonly overallScore: number;
  readonly categoryScores: Record<MetricCategory, number>;
  readonly metrics: MetricResult[];
  /** Real token usage from the judgeArticle call this score required — the basis for P4's cost benchmarking. Every scoreArticle call makes exactly one judgeArticle call, so this is always populated, never optional. */
  readonly usage: TokenUsage;
  /**
   * Hard-cadence pass-bar result (Ticket 3). When `pass === false`, the
   * `overallScore` is clamped to 0 and `failures` lists every rule
   * violated — the rewrite loop and dashboard use this to surface
   * actionable, metric-specific feedback instead of just "the score is
   * low". Always present, never undefined, so consumers don't need a
   * null-check.
   */
  readonly passBarResult: PassBarResult;
}

/**
 * Scores a real or drafted article on the 21 EQ metrics (15 mechanical +
 * 1 internal cv signal consumed only by the cadence pass-bar + 5 LLM-judged),
 * plus up to 5 more deterministic SEO coverage metrics when options.seo
 * carries a target query (Mechanism A — see seo-metrics.ts).
 * This is the seam for an external scoring engine: another adapter could
 * implement this same port with zero changes to DraftArticleUseCase's
 * rewrite loop, exactly like LlmPort's provider swap works today.
 * LocalEqScoringAdapter is the current implementation.
 */
export interface ScoringPort {
  /**
   * `writerSlug`, when given, looks up that writer's per-writer
   * category weights (P5 / EQ-CE-16, derived from editor feedback) —
   * omit it (e.g. site-threshold calibration scoring a general
   * population sample) to always use the equal-weight default, since
   * a site-wide bar should not be skewed by any one writer's feedback.
   */
  /**
   * `options.cadence`, when given, replaces the fixed sentence- and paragraph-length bands with the writer's own
   * (see cadence-targets.ts). Omit it for the generic bands.
   * `options.seo`, when given, adds the deterministic SEO coverage metrics
   * (see seo-metrics.ts) scored against the target query + measured SERP
   * landscape. Omit or null for jobs without a target query — scoring is
   * then exactly the pre-Mechanism-A behavior.
   */
  scoreArticle(article: ScorableArticle, writerSlug?: string, options?: { cadence?: CadenceTargets | null; seo?: SeoScoringContext | null }): Promise<ArticleScore>;
}
