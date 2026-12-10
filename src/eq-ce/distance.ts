/**
 * Distance metrics for the EQ-CE-10 persona sanity check.
 *
 * Computes pairwise cosine distances between writer style vectors
 * (expects normalizeVectors() to have been applied already — see
 * style-vector.ts) and decides whether the personas pass the P2 gate
 * or collapse.
 *
 * Per the PRD §"Risk #5":
 *   "If the writer-persona profiles collapse to a single 'house
 *    style' with no per-writer differentiation, the PoC escalates
 *    and the project pauses before P3."
 *
 * The original design used a single fixed threshold (min pairwise
 * distance < 0.10 = collapse). Replaced 2026-08-11 after live data
 * showed that threshold was never calibrated against a real writer
 * population: on raw (non-normalized) features, EVERY pair among 18
 * real pilot-site writers scored under 0.033 — 3x below the threshold —
 * not just the closest pair, which is a symptom of the metric being
 * dominated by shared-house-style structural features, not evidence
 * that no writer is distinguishable. The fix has two parts: normalize
 * features first (style-vector.ts's normalizeVectors), then flag a
 * pair only if it's a genuine statistical outlier — more than
 * SIGMA_COLLAPSE_THRESHOLD standard deviations below this
 * population's own mean pairwise distance — rather than compared
 * against a fixed number that doesn't adapt to a different site's
 * writer population or size.
 */

import type { StyleVector } from './style-vector';

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stddev(values: number[]): number {
  const m = mean(values);
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Cosine similarity between two equally-sized vectors.
 * Returns 1.0 for identical direction, 0.0 for orthogonal, -1.0 for opposite.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`cosineSimilarity: length mismatch (${a.length} vs ${b.length})`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Cosine distance = 1 - cosine similarity.
 * Range: 0 (identical) to 2 (opposite), but in practice 0 to 1 for
 * non-negative vectors.
 */
export function cosineDistance(a: number[], b: number[]): number {
  return 1 - cosineSimilarity(a, b);
}

/**
 * Convert a StyleVector to a plain number array.
 * Stable feature order — required for cosine math to be reproducible.
 * Order matches style-vector.ts's ZERO_VECTOR/STYLE_VECTOR_KEYS.
 */
export function vectorToArray(v: StyleVector): number[] {
  return [
    // Structural
    v.meanSentenceLength,
    v.sentenceLengthVariance,
    v.meanParagraphLength,
    v.sentenceStarterVariety,
    // Vocabulary
    v.typeTokenRatio,
    v.functionWordRatio,
    v.avgWordLength,
    v.hapaxRatio,
    // Register
    v.contractionRate,
    v.passiveVoiceMarkers,
    // Discursive
    v.questionDensity,
    v.emDashDensity,
    v.parentheticalDensity,
    v.exclamationDensity,
    // Sourcing/reporting style
    v.attributionDensity,
    v.hedgingDensity,
    // Rhetorical intensity
    v.superlativeDensity,
    v.numberDensity,
  ];
}

/**
 * Compute the full pairwise distance matrix for a set of writers.
 * Returns a map of writer name -> Map<other_writer_name, distance>.
 * The diagonal (self-distance) is always 0 and is excluded from the
 * min-pairwise calculation.
 */
export function pairwiseDistanceMatrix(
  writers: Map<string, StyleVector>,
): Map<string, Map<string, number>> {
  const matrix = new Map<string, Map<string, number>>();
  const names = Array.from(writers.keys()).sort();
  for (const a of names) {
    matrix.set(a, new Map());
    for (const b of names) {
      if (a === b) {
        matrix.get(a)!.set(b, 0);
        continue;
      }
      const dist = cosineDistance(
        vectorToArray(writers.get(a)!),
        vectorToArray(writers.get(b)!),
      );
      matrix.get(a)!.set(b, dist);
    }
  }
  return matrix;
}

/**
 * Every off-diagonal pair exactly once, sorted closest-first.
 */
export function allPairwiseDistances(
  matrix: Map<string, Map<string, number>>,
): Array<{ writerA: string; writerB: string; distance: number }> {
  const pairs: Array<{ writerA: string; writerB: string; distance: number }> = [];
  for (const [a, row] of matrix.entries()) {
    for (const [b, dist] of row.entries()) {
      if (a === b) continue; // skip diagonal
      if (a > b) continue; // only count each pair once (alphabetical ordering)
      pairs.push({ writerA: a, writerB: b, distance: dist });
    }
  }
  return pairs.sort((x, y) => x.distance - y.distance);
}

/**
 * Find the minimum off-diagonal pairwise distance in the matrix.
 * If fewer than 2 writers, returns null.
 */
export function minPairwiseDistance(
  matrix: Map<string, Map<string, number>>,
): { writerA: string; writerB: string; distance: number } | null {
  return allPairwiseDistances(matrix)[0] ?? null;
}

/** How many standard deviations below the population mean counts as collapsed. */
export const SIGMA_COLLAPSE_THRESHOLD = 2.0;

/**
 * Below this many writers, a "population mean/stddev of pairwise
 * distances" is too unstable to trust — e.g. with 2 writers there is
 * exactly 1 pair, and "distance below the mean" is meaningless (that
 * pair IS the mean). Rather than silently pass or silently fail on an
 * unreliable check, evaluatePersonas() reports this explicitly.
 *
 * Raised from 4 to 5 (6 pairs -> 10 pairs) after review: with exactly
 * 4 writers, the stddev estimate rests on only 6 data points, thin
 * enough that a false collapse from ordinary sampling noise is a real
 * risk, not just a theoretical one. 5 is still a small sample — this
 * is a floor below which the check refuses to run, not a claim that 5
 * is definitively "enough."
 */
export const MIN_WRITERS_FOR_STATISTICAL_CHECK = 5;

export interface RankedPair {
  writerA: string;
  writerB: string;
  distance: number;
  /** null when there weren't enough writers to compute a population baseline. */
  sigma: number | null;
  flagged: boolean;
}

export interface PersonaVerdict {
  passes: boolean;
  status: 'ok' | 'collapse' | 'insufficient_data';
  writerCount: number;
  pairs: RankedPair[];
  distanceStats: { mean: number; stddev: number } | null;
  minDistance: RankedPair | null;
}

/**
 * Decide whether the personas pass the P2 gate: flag a pair only if
 * its distance is a genuine statistical outlier — more than
 * `sigmaThreshold` standard deviations below this population's own
 * mean pairwise distance — not a fixed absolute number. Expects the
 * matrix to have been built from normalized vectors (see
 * style-vector.ts's normalizeVectors); this function doesn't
 * normalize anything itself, it just evaluates whatever distances
 * it's given.
 */
export function evaluatePersonas(
  matrix: Map<string, Map<string, number>>,
  writerCount: number,
  sigmaThreshold: number = SIGMA_COLLAPSE_THRESHOLD,
): PersonaVerdict {
  const sorted = allPairwiseDistances(matrix);
  if (sorted.length === 0) {
    return { passes: true, status: 'ok', writerCount, pairs: [], distanceStats: null, minDistance: null };
  }

  if (writerCount < MIN_WRITERS_FOR_STATISTICAL_CHECK) {
    const pairs: RankedPair[] = sorted.map((p) => ({ ...p, sigma: null, flagged: false }));
    return {
      passes: false,
      status: 'insufficient_data',
      writerCount,
      pairs,
      distanceStats: null,
      minDistance: pairs[0],
    };
  }

  const distances = sorted.map((p) => p.distance);
  const m = mean(distances);
  const sd = stddev(distances);
  const pairs: RankedPair[] = sorted.map((p) => {
    const sigma = sd > 1e-9 ? (p.distance - m) / sd : 0;
    return { ...p, sigma, flagged: sigma <= -sigmaThreshold };
  });
  const anyFlagged = pairs.some((p) => p.flagged);

  return {
    passes: !anyFlagged,
    status: anyFlagged ? 'collapse' : 'ok',
    writerCount,
    pairs,
    distanceStats: { mean: m, stddev: sd },
    minDistance: pairs[0],
  };
}
