import {
  cosineSimilarity,
  cosineDistance,
  vectorToArray,
  pairwiseDistanceMatrix,
  allPairwiseDistances,
  minPairwiseDistance,
  evaluatePersonas,
  SIGMA_COLLAPSE_THRESHOLD,
  MIN_WRITERS_FOR_STATISTICAL_CHECK,
} from './distance';
import type { StyleVector } from './style-vector';

/** Base vector with every feature at 0 — tests override only what they need. */
function vec(overrides: Partial<StyleVector> = {}): StyleVector {
  return {
    meanSentenceLength: 0,
    sentenceLengthVariance: 0,
    meanParagraphLength: 0,
    sentenceStarterVariety: 0,
    typeTokenRatio: 0,
    functionWordRatio: 0,
    avgWordLength: 0,
    hapaxRatio: 0,
    contractionRate: 0,
    passiveVoiceMarkers: 0,
    questionDensity: 0,
    emDashDensity: 0,
    parentheticalDensity: 0,
    exclamationDensity: 0,
    attributionDensity: 0,
    hedgingDensity: 0,
    superlativeDensity: 0,
    numberDensity: 0,
    ...overrides,
  };
}

describe('cosineSimilarity / cosineDistance', () => {
  it('is 1.0 / 0.0 for identical vectors', () => {
    const a = [1, 2, 3, 4];
    expect(cosineSimilarity(a, [...a])).toBeCloseTo(1.0, 10);
    expect(cosineDistance(a, [...a])).toBeCloseTo(0.0, 10);
  });

  it('is 0.0 / 1.0 for orthogonal unit vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0.0, 10);
    expect(cosineDistance([1, 0], [0, 1])).toBeCloseTo(1.0, 10);
  });

  it('is -1.0 / 2.0 for opposite vectors', () => {
    expect(cosineSimilarity([1, 2], [-1, -2])).toBeCloseTo(-1.0, 10);
    expect(cosineDistance([1, 2], [-1, -2])).toBeCloseTo(2.0, 10);
  });

  it('is 0 similarity when either vector is all-zero (guards div-by-zero, does not throw/NaN)', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(Number.isNaN(cosineSimilarity([0, 0], [1, 1]))).toBe(false);
  });

  it('throws on mismatched lengths', () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow(/length mismatch/);
  });

  it('a known non-trivial case matches hand computation', () => {
    // a=[1,0,0], b=[1,1,0] -> dot=1, |a|=1, |b|=sqrt(2) -> cos = 1/sqrt(2)
    const cos = cosineSimilarity([1, 0, 0], [1, 1, 0]);
    expect(cos).toBeCloseTo(1 / Math.sqrt(2), 10);
    expect(cosineDistance([1, 0, 0], [1, 1, 0])).toBeCloseTo(1 - 1 / Math.sqrt(2), 10);
  });
});

describe('vectorToArray', () => {
  it('produces a stable 18-element order', () => {
    const v = vec({ meanSentenceLength: 0.1, numberDensity: 0.9 });
    const arr = vectorToArray(v);
    expect(arr).toHaveLength(18);
    expect(arr[0]).toBe(0.1); // meanSentenceLength is first
    expect(arr[17]).toBe(0.9); // numberDensity is last
  });
});

describe('pairwiseDistanceMatrix / allPairwiseDistances / minPairwiseDistance', () => {
  it('self-distance is always 0', () => {
    const writers = new Map([
      ['Alice', vec({ meanSentenceLength: 0.5 })],
      ['Bob', vec({ meanSentenceLength: 0.9 })],
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    expect(matrix.get('Alice')!.get('Alice')).toBe(0);
    expect(matrix.get('Bob')!.get('Bob')).toBe(0);
  });

  it('is symmetric: d(A,B) === d(B,A)', () => {
    const writers = new Map([
      ['Alice', vec({ meanSentenceLength: 0.5, typeTokenRatio: 0.3 })],
      ['Bob', vec({ meanSentenceLength: 0.9, typeTokenRatio: 0.1 })],
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    expect(matrix.get('Alice')!.get('Bob')).toBeCloseTo(matrix.get('Bob')!.get('Alice')!, 10);
  });

  it('allPairwiseDistances counts each pair exactly once, sorted closest-first', () => {
    const writers = new Map([
      ['Alice', vec({ meanSentenceLength: 1 })],
      ['Bob', vec({ meanSentenceLength: 1 })], // identical to Alice -> distance 0
      ['Carol', vec({ exclamationDensity: 1 })], // orthogonal to both -> distance 1
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    const pairs = allPairwiseDistances(matrix);
    expect(pairs).toHaveLength(3); // 3 writers -> C(3,2) = 3 pairs, not 6
    expect(pairs[0].distance).toBeCloseTo(0, 10); // Alice/Bob closest
    expect([pairs[0].writerA, pairs[0].writerB].sort()).toEqual(['Alice', 'Bob']);
  });

  it('minPairwiseDistance returns null for an empty/single-writer matrix', () => {
    expect(minPairwiseDistance(new Map())).toBeNull();
    const single = pairwiseDistanceMatrix(new Map([['Alice', vec()]]));
    expect(minPairwiseDistance(single)).toBeNull();
  });
});

describe('evaluatePersonas', () => {
  it('reports insufficient_data below MIN_WRITERS_FOR_STATISTICAL_CHECK, never silently passes or fails', () => {
    const writers = new Map([
      ['Alice', vec({ meanSentenceLength: 0.1 })],
      ['Bob', vec({ meanSentenceLength: 0.9 })],
      ['Carol', vec({ meanSentenceLength: 0.5 })],
    ]);
    expect(writers.size).toBeLessThan(MIN_WRITERS_FOR_STATISTICAL_CHECK);
    const matrix = pairwiseDistanceMatrix(writers);
    const verdict = evaluatePersonas(matrix, writers.size);
    expect(verdict.status).toBe('insufficient_data');
    expect(verdict.passes).toBe(false);
    expect(verdict.distanceStats).toBeNull();
    // Every pair still reported, just with sigma: null instead of a
    // number pretending to be statistically meaningful.
    expect(verdict.pairs.every((p) => p.sigma === null && !p.flagged)).toBe(true);
  });

  it('passes when every pair is within the sigma threshold of the population mean', () => {
    // 5 writers, spread roughly evenly across a feature — no pair
    // should be an outlier relative to the others.
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 0.1, typeTokenRatio: 0.5 })],
      ['B', vec({ meanSentenceLength: 0.3, typeTokenRatio: 0.4 })],
      ['C', vec({ meanSentenceLength: 0.5, typeTokenRatio: 0.6 })],
      ['D', vec({ meanSentenceLength: 0.7, typeTokenRatio: 0.3 })],
      ['E', vec({ meanSentenceLength: 0.9, typeTokenRatio: 0.7 })],
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    const verdict = evaluatePersonas(matrix, writers.size);
    expect(verdict.status).toBe('ok');
    expect(verdict.passes).toBe(true);
    expect(verdict.distanceStats).not.toBeNull();
    expect(verdict.pairs.every((p) => !p.flagged)).toBe(true);
  });

  it('flags a pair that is a genuine statistical outlier — the real-data shape (one near-identical pair among a well-spread population)', () => {
    // 4 writers spread apart, plus a 5th that's a near-duplicate of
    // one of them — mirrors the real pilot.example finding (Asiya Ali/James
    // Kay): one outlier pair inside an otherwise well-differentiated
    // population, not a globally collapsed one.
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 0.1, typeTokenRatio: 0.9, questionDensity: 0.05 })],
      ['B', vec({ meanSentenceLength: 0.9, typeTokenRatio: 0.1, questionDensity: 0.9 })],
      ['C', vec({ meanSentenceLength: 0.5, typeTokenRatio: 0.5, questionDensity: 0.5, emDashDensity: 0.8 })],
      ['D', vec({ meanSentenceLength: 0.3, typeTokenRatio: 0.7, questionDensity: 0.2, exclamationDensity: 0.9 })],
      ['E_near_duplicate_of_D', vec({ meanSentenceLength: 0.30001, typeTokenRatio: 0.70001, questionDensity: 0.20001, exclamationDensity: 0.90001 })],
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    const verdict = evaluatePersonas(matrix, writers.size);
    expect(verdict.status).toBe('collapse');
    expect(verdict.passes).toBe(false);
    expect(verdict.minDistance).not.toBeNull();
    expect([verdict.minDistance!.writerA, verdict.minDistance!.writerB].sort()).toEqual(
      ['D', 'E_near_duplicate_of_D'],
    );
    expect(verdict.minDistance!.flagged).toBe(true);
    expect(verdict.minDistance!.sigma).not.toBeNull();
    expect(verdict.minDistance!.sigma!).toBeLessThanOrEqual(-SIGMA_COLLAPSE_THRESHOLD);
    // Not every pair should be flagged — only the genuine outlier(s).
    // This is the exact behavior that distinguishes the fixed gate
    // from the old one, which flagged literally every pair.
    expect(verdict.pairs.filter((p) => p.flagged).length).toBeLessThan(verdict.pairs.length);
  });

  it('sigma is computed correctly against the population mean/stddev (hand-verifiable)', () => {
    // Construct a case where distances are known exactly:
    // A and B are identical (distance 0); C is orthogonal to both (distance 1 to each).
    // Pairs: (A,B)=0, (A,C)=1, (B,C)=1 -- only 3 pairs, and
    // writerCount(3) < MIN_WRITERS_FOR_STATISTICAL_CHECK(5) ->
    // insufficient_data. Use 5 mutually-orthogonal-except-A/B writers
    // (10 pairs) to actually exercise the sigma math.
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 1 })],
      ['B', vec({ meanSentenceLength: 1 })], // == A
      ['C', vec({ typeTokenRatio: 1 })], // orthogonal to A/B
      ['D', vec({ functionWordRatio: 1 })], // orthogonal to A/B/C
      ['E', vec({ contractionRate: 1 })], // orthogonal to A/B/C/D
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    const verdict = evaluatePersonas(matrix, writers.size);
    expect(verdict.status).toBe('collapse'); // A/B at distance 0 is a real outlier here
    // 10 pairs total: (A,B)=0, the other 9 are all mutually orthogonal -> 1
    const distances = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    const expectedMean = distances.reduce((a, b) => a + b, 0) / distances.length;
    const expectedVariance =
      distances.reduce((a, b) => a + (b - expectedMean) ** 2, 0) / distances.length;
    const expectedStd = Math.sqrt(expectedVariance);
    expect(verdict.distanceStats!.mean).toBeCloseTo(expectedMean, 10);
    expect(verdict.distanceStats!.stddev).toBeCloseTo(expectedStd, 10);
    const abPair = verdict.pairs.find(
      (p) => [p.writerA, p.writerB].sort().join(',') === 'A,B',
    )!;
    expect(abPair.sigma).toBeCloseTo((0 - expectedMean) / expectedStd, 10);
  });

  it('returns passes:true, status:ok, empty pairs for a single writer or empty population', () => {
    expect(evaluatePersonas(new Map(), 0)).toEqual({
      passes: true,
      status: 'ok',
      writerCount: 0,
      pairs: [],
      distanceStats: null,
      minDistance: null,
    });
  });

  it('respects a custom sigmaThreshold override', () => {
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 0.1 })],
      ['B', vec({ meanSentenceLength: 0.15 })], // close-ish to A
      ['C', vec({ meanSentenceLength: 0.5 })],
      ['D', vec({ meanSentenceLength: 0.9 })],
      ['E', vec({ meanSentenceLength: 0.6 })],
    ]);
    const matrix = pairwiseDistanceMatrix(writers);
    // A very loose threshold (10 sigma) should never flag anything on this small a population.
    const looseVerdict = evaluatePersonas(matrix, writers.size, 10);
    expect(looseVerdict.pairs.every((p) => !p.flagged)).toBe(true);
    expect(looseVerdict.passes).toBe(true);
  });
});
