import { ALL_CATEGORIES } from './category-weights';
import type { ArticleScore, MetricCategory } from './ports/scoring.port';

/**
 * A site's calibrated quality bar — derived from a real sample of that
 * site's own published articles (see calibrate-site-threshold.use-case.ts),
 * not a guessed number. Two kinds of thresholds, confirmed with Michael:
 * an overall-only bar isn't enough — one badly failing category (e.g.
 * zero sources) can get averaged away by strong ones elsewhere, so a
 * draft must clear BOTH the overall bar AND every one of the 6
 * category floors, not just the average.
 */
export interface SiteThreshold {
  readonly site: string;
  readonly overallThreshold: number;
  readonly categoryFloors: Record<MetricCategory, number>;
  /** How many real articles were sampled to derive this — for the "is this trustworthy" question, not just the numbers themselves. */
  readonly sampleSize: number;
  readonly calibratedAt: string;
  /**
   * True when calibrated from a small sample (< MIN_CONFIDENT_SAMPLE in
   * calibrate-site-threshold.use-case.ts): the percentile bar is noisy
   * and will move as the site grows. Callers should surface this to the
   * operator (e.g. as a draft-job warning), never treat it as a silent
   * default. Absent/undefined means a full-confidence calibration.
   */
  readonly lowConfidence?: boolean;
}

export interface ThresholdVerdict {
  readonly passes: boolean;
  /** Every category that failed its own floor, even if the overall threshold passed — the exact "hidden by the average" case this two-part gate exists to catch. */
  readonly failedCategories: MetricCategory[];
  readonly overallPassed: boolean;
}

/**
 * The actual pass/fail gate — reused by both the rewrite loop (Phase
 * 3) and cost-benchmark reporting (Phase 4). Only needs overallScore
 * and categoryScores, so it accepts that minimal shape rather than
 * the full ArticleScore — Phase 4's cost benchmarking had a
 * GraphQL-DTO score (ArticleScoreType) at that point, not the domain
 * type, and there's no reason to force a cast just to satisfy fields
 * (metrics, usage) this function never reads.
 */
export function evaluateThreshold(
  score: Pick<ArticleScore, 'overallScore' | 'categoryScores'>,
  threshold: SiteThreshold,
): ThresholdVerdict {
  const overallPassed = score.overallScore >= threshold.overallThreshold;
  const failedCategories = ALL_CATEGORIES.filter((c) => score.categoryScores[c] < threshold.categoryFloors[c]);
  return { passes: overallPassed && failedCategories.length === 0, failedCategories, overallPassed };
}
