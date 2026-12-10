import type { ArticleScore, MetricCategory, MetricResult } from './ports/scoring.port';
import type { TokenUsage } from '../../drafting/domain/ports/llm.port';

export const ALL_CATEGORIES: MetricCategory[] = [
  'ACCURACY',
  'CLARITY_READABILITY',
  'STRUCTURE_FLOW',
  'SOURCES_EVIDENCE',
  'EDITORIAL',
  'SEO',
];

/**
 * Per-metric weight WITHIN its category (categories themselves are
 * equal-weighted, 1/6 each — see computeOverallScore). Every metric is
 * 1 except readability_grade/flesch_reading_ease, which are near-exact
 * affine duals of each other (both are linear combinations of the same
 * two ratios: words/sentence and syllables/word) — 0.5 each, combined
 * weight equal to one normal metric slot, so this one underlying
 * signal isn't double-counted. Same precedent style-vector.ts already
 * set when it dropped quoteDensity entirely for the same reason
 * (r=0.80 correlation with attributionDensity).
 *
 * Flagged, not silently absorbed: ACCURACY has exactly one metric
 * (numeric_consistency_score, LLM-judged and non-deterministic), so it
 * carries as much category weight as SOURCES_EVIDENCE's four metrics
 * combined. That's a consequence of the given 18-metric list, not a bug.
 */
const METRIC_WEIGHTS: Record<string, number> = {
  readability_grade: 0.5,
  flesch_reading_ease: 0.5,
};

function weightOf(metricName: string): number {
  return METRIC_WEIGHTS[metricName] ?? 1;
}

/** Equal weight for every category — the original, always-available default (P5 per-writer overrides start from this, never replace it outright). */
export const DEFAULT_CATEGORY_WEIGHTS: Record<MetricCategory, number> = {
  ACCURACY: 1,
  CLARITY_READABILITY: 1,
  STRUCTURE_FLOW: 1,
  SOURCES_EVIDENCE: 1,
  EDITORIAL: 1,
  SEO: 1,
};

export function computeCategoryScores(metrics: MetricResult[]): Record<MetricCategory, number> {
  const scores: Record<MetricCategory, number> = {
    ACCURACY: 0,
    CLARITY_READABILITY: 0,
    STRUCTURE_FLOW: 0,
    SOURCES_EVIDENCE: 0,
    EDITORIAL: 0,
    SEO: 0,
  };

  for (const category of ALL_CATEGORIES) {
    const inCategory = metrics.filter((m) => m.category === category);
    if (inCategory.length === 0) continue;
    const totalWeight = inCategory.reduce((sum, m) => sum + weightOf(m.name), 0);
    const weightedSum = inCategory.reduce((sum, m) => sum + weightOf(m.name) * m.normalizedScore, 0);
    scores[category] = totalWeight > 0 ? weightedSum / totalWeight : 0;
  }
  return scores;
}

/**
 * overallScore = weighted mean of the 6 category scores. With
 * DEFAULT_CATEGORY_WEIGHTS (all 1) this is exactly the original plain
 * mean — per-writer weights (P5 / EQ-CE-16) only take effect when
 * explicitly passed, never change scoring for a writer with no
 * recalibration on record.
 *
 * The derivation formula in recalibrate-writer-weights.use-case.ts
 * clamps per-writer weights to [1, 1+BOOST_FACTOR] by construction, so
 * `totalWeight` here is always ≥ 6 (the 6 default-weight categories)
 * in normal flow. The totalWeight===0 branch is a safety net ONLY for
 * hand-edited / corrupted ~/.eq-ce/writer-weights/<slug>.json files —
 * throwing here surfaces the caller bug instead of returning 0
 * (which downstream EQ-evaluateThreshold would treat as a perfect
 * zero, failing unpredictably relative to whatever a real drift verdict
 * meant). Sentinel review flagged the silent-zero footgun; this is
 * the boundary rejection that catches it.
 */
export function computeOverallScore(
  categoryScores: Record<MetricCategory, number>,
  weights: Record<MetricCategory, number> = DEFAULT_CATEGORY_WEIGHTS,
): number {
  const totalWeight = ALL_CATEGORIES.reduce((sum, c) => sum + weights[c], 0);
  if (totalWeight === 0) {
    throw new Error(
      'computeOverallScore: total weight is 0 — all 6 categories have weight 0. ' +
        'This indicates a corrupted ~/.eq-ce/writer-weights/<slug>.json file ' +
        '(the derivation path clamps to [1, 3] by construction). ' +
        'Re-run `eq-ce recalibrate-weights --writer <slug>` to regenerate, ' +
        'or inspect the file by hand and ensure all 6 categories have weight ≥ 1.',
    );
  }
  const weightedSum = ALL_CATEGORIES.reduce((sum, c) => sum + categoryScores[c] * weights[c], 0);
  return weightedSum / totalWeight;
}

export function buildArticleScore(
  metrics: MetricResult[],
  usage: TokenUsage,
  weights: Record<MetricCategory, number> = DEFAULT_CATEGORY_WEIGHTS,
  // REQUIRED (was optional with a fallback). Sentinel review WARN: any caller
  // that forgets to thread passBarResult through will get a TypeScript error
  // at the call site — compile-time guarantee that the cadence gate can't
  // be silently skipped. This was previously an optional param with a
  // default of pass=false (which clamped overallScore to 0 but made the
  // failure mode silent at runtime); making it required makes the failure
  // mode a compile error.
  passBarResult: ArticleScore['passBarResult'],
): ArticleScore {
  const categoryScores = computeCategoryScores(metrics);
  const finalPassBar = passBarResult;
  const baseScore = computeOverallScore(categoryScores, weights);
  // Clamp overallScore to 0 when the hard cadence pass-bar fails — a draft
  // with AI-voice uniform paragraphs cannot ship even if every other
  // dimension scores 100. Surface the failure reasons in passBarResult
  // for the rewrite loop and dashboard.
  const finalScore = finalPassBar.pass ? baseScore : 0;
  return {
    overallScore: finalScore,
    categoryScores,
    metrics,
    usage,
    passBarResult: finalPassBar,
  };
}
