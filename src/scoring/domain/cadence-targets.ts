/**
 * What a writer's own articles look like on the two cadence measures the review gates on: how long their
 * sentences and paragraphs run. The fixed bands in mechanical-metrics.ts suit a generic news writer; a writer
 * whose real paragraphs average 30 words is not served by a gate that wants 40 to 80.
 */
export interface Band {
  min: number;
  max: number;
  /** The writer's own average, which the prompt asks the model to aim for. */
  mean: number;
}

export interface CadenceTargets {
  sentence: Band;
  paragraph: Band;
}

/** Fewer articles than this and a writer's spread is noise: callers keep the fixed bands. */
export const MIN_ARTICLES_FOR_CADENCE = 5;

/**
 * The band the writer's own articles fall in: their average, give or take one and a half standard deviations of
 * article-to-article spread, and never narrower than a quarter of the average either side (a writer who is very
 * consistent should not get a band no draft can hit). `floor` stops a band reaching down to nonsense.
 */
export function bandAround(perArticle: readonly number[], floor: number): Band | null {
  const values = perArticle.filter((v) => Number.isFinite(v) && v > 0);
  if (values.length < MIN_ARTICLES_FOR_CADENCE) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  const half = Math.max(1.5 * Math.sqrt(variance), 0.25 * mean);
  return { min: Math.max(floor, mean - half), max: mean + half, mean };
}
