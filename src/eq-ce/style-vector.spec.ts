import { vectorizeArticle, averageVectors, normalizeVectors, vectorsByWriter } from './style-vector';
import type { StyleVector, Article } from './style-vector';

describe('vectorizeArticle', () => {
  it('returns an all-zero vector for empty/whitespace-only input', () => {
    const v = vectorizeArticle('');
    expect(v.meanSentenceLength).toBe(0);
    expect(v.typeTokenRatio).toBe(0);
    const v2 = vectorizeArticle('   \n\n   ');
    expect(v2.meanSentenceLength).toBe(0);
  });

  it('computes exact question/exclamation density on a hand-verifiable example', () => {
    // Sentences (via splitSentences): "What is this?", "What is that?", "Amazing!"
    // -> 3 sentences. Two '?' characters, one '!' in the whole body.
    const v = vectorizeArticle('What is this? What is that? Amazing!');
    expect(v.questionDensity).toBeCloseTo(2 / 3, 10);
    expect(v.exclamationDensity).toBeCloseTo(1 / 3, 10);
    expect(v.emDashDensity).toBe(0);
    expect(v.parentheticalDensity).toBe(0);
  });

  it('counts ALL contractions/passive constructions, not just the first (regression test for the missing /g flag)', () => {
    // Sentences: "It's fine.", "It's okay.", "The car was hit by a truck."
    // "It's" appears twice -> contractionRate must reflect 2, not 1.
    // "was hit" is one passive construction -> passiveRate reflects 1/3.
    const v = vectorizeArticle("It's fine. It's okay. The car was hit by a truck.");
    expect(v.contractionRate).toBeCloseTo(2 / 3, 10);
    expect(v.passiveVoiceMarkers).toBeCloseTo(1 / 3, 10);
  });

  it('counts contractions written with typographic apostrophes (curly quotes)', () => {
    // Modern editorial sites (Kotaku et al.) emit U+2019, which the
    // contraction regex cannot match — without normalisation the persona
    // claims the writer "never contracts" and the voice gate chases an
    // unreachable target. Same text, curly vs straight, must measure equal.
    const curly = vectorizeArticle('It’s fine. It’s okay. The car was hit by a truck.');
    const straight = vectorizeArticle("It's fine. It's okay. The car was hit by a truck.");
    expect(curly.contractionRate).toBeCloseTo(2 / 3, 10);
    expect(curly.contractionRate).toBe(straight.contractionRate);
  });

  it('measures curly double quotes identically to straight ones', () => {
    // U+201C/201D carry no metric of their own today, but they sit between
    // sentence-ending punctuation and the whitespace splitSentences keys
    // on — same text, curly vs straight, must measure equal or a
    // curly-emitting source and a straight-emitting source diverge purely
    // on typography. (Same normalisation contract as normalizeForCadenceMatching.)
    const curly = vectorizeArticle('She said “It’s over.” Then she left. It was done.');
    const straight = vectorizeArticle('She said "It\'s over." Then she left. It was done.');
    expect(curly.contractionRate).toBe(straight.contractionRate);
    expect(curly.meanSentenceLength).toBe(straight.meanSentenceLength);
    expect(curly.typeTokenRatio).toBe(straight.typeTokenRatio);
  });

  it('detects em-dashes and parentheticals', () => {
    const v = vectorizeArticle('This is fine — really (I mean it). Another sentence (also fine).');
    // 2 sentences ("This is fine — really (I mean it).", "Another sentence (also fine).")
    expect(v.emDashDensity).toBeCloseTo(1 / 2, 10);
    expect(v.parentheticalDensity).toBeCloseTo(2 / 2, 10);
  });

  it('typeTokenRatio is 1.0 when every word is unique, less than 1.0 with repeats', () => {
    const allUnique = vectorizeArticle('The quick brown fox jumps.');
    expect(allUnique.typeTokenRatio).toBe(1);
    const withRepeats = vectorizeArticle('The cat and the cat and the cat.');
    expect(withRepeats.typeTokenRatio).toBeLessThan(1);
  });

  it('computes avgWordLength and hapaxRatio on a hand-verifiable example', () => {
    // Tokens: the, cat, sat, on, the, mat (6 tokens, "the" repeated).
    // Lengths: 3,3,3,2,3,3 -> sum 17, mean 17/6 -> scaled by /10.
    // hapax (count===1): cat, sat, on, mat -> 4 of 6 tokens.
    const v = vectorizeArticle('The cat sat on the mat.');
    expect(v.avgWordLength).toBeCloseTo((17 / 6) / 10, 10);
    expect(v.hapaxRatio).toBeCloseTo(4 / 6, 10);
  });

  it('computes attributionDensity and hedgingDensity on hand-verifiable examples', () => {
    // 3 sentences, 3 reporting verbs: said, told, reported
    const attributed = vectorizeArticle('He said something. She told me. It was reported.');
    expect(attributed.attributionDensity).toBeCloseTo(1, 10);
    // 2 sentences, 2 hedging terms: allegedly, reportedly
    const hedged = vectorizeArticle('This allegedly happened. It reportedly was true.');
    expect(hedged.hedgingDensity).toBeCloseTo(1, 10);
  });

  it('computes superlativeDensity and numberDensity on hand-verifiable examples', () => {
    // 2 sentences: "biggest" (curated list) + "most shocking" (most+word pattern) -> 2 matches
    const superlatives = vectorizeArticle('This is the biggest scandal. It is also the most shocking event.');
    expect(superlatives.superlativeDensity).toBeCloseTo(1, 10);
    // 2 sentences, 2 numerals: 42, 100
    const numbers = vectorizeArticle('He is 42 years old. She scored 100 points.');
    expect(numbers.numberDensity).toBeCloseTo(1, 10);
  });
});

describe('averageVectors', () => {
  it('returns an all-zero vector for an empty array', () => {
    const v = averageVectors([]);
    expect(v.meanSentenceLength).toBe(0);
    expect(v.typeTokenRatio).toBe(0);
  });

  it('is a plain arithmetic mean across the 12 features', () => {
    const a = vectorizeArticle('What is this?'); // 1 sentence, 1 question
    const b = vectorizeArticle('Amazing! Wow!'); // 2 sentences, 0 questions, 2 exclamations
    const avg = averageVectors([a, b]);
    expect(avg.questionDensity).toBeCloseTo((a.questionDensity + b.questionDensity) / 2, 10);
    expect(avg.exclamationDensity).toBeCloseTo((a.exclamationDensity + b.exclamationDensity) / 2, 10);
  });
});

describe('vectorsByWriter', () => {
  it('groups by author and skips articles with no author', () => {
    const articles: Article[] = [
      { author: 'Alice', body: 'What is this?' },
      { author: 'Alice', body: 'Amazing!' },
      { author: 'Bob', body: 'Really — I mean it (truly).' },
      { author: '', body: 'orphaned, no author' },
    ];
    const byWriter = vectorsByWriter(articles);
    expect(Array.from(byWriter.keys()).sort()).toEqual(['Alice', 'Bob']);
  });
});

describe('normalizeVectors', () => {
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

  it('returns the population unchanged when fewer than 2 writers (cannot compute variance)', () => {
    const one = new Map([['Alice', vec({ meanSentenceLength: 0.5 })]]);
    const result = normalizeVectors(one);
    expect(result.get('Alice')).toEqual(one.get('Alice'));
  });

  it('produces exact hand-verifiable z-scores for a simple 3-writer population', () => {
    // meanSentenceLength values: 0.1, 0.3, 0.5 -> mean=0.3.
    // normalizeVectors uses this file's stddev() helper, which is
    // SAMPLE variance (divides by n-1, Bessel's correction), not
    // population variance (divide by n) -- match that here.
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 0.1 })],
      ['B', vec({ meanSentenceLength: 0.3 })],
      ['C', vec({ meanSentenceLength: 0.5 })],
    ]);
    const normalized = normalizeVectors(writers);
    const values = [0.1, 0.3, 0.5];
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
    const std = Math.sqrt(variance);
    expect(normalized.get('A')!.meanSentenceLength).toBeCloseTo((0.1 - mean) / std, 10);
    expect(normalized.get('B')!.meanSentenceLength).toBeCloseTo((0.3 - mean) / std, 10);
    expect(normalized.get('C')!.meanSentenceLength).toBeCloseTo((0.5 - mean) / std, 10);
    // B is exactly at the mean -> z-score 0
    expect(normalized.get('B')!.meanSentenceLength).toBeCloseTo(0, 10);
  });

  it('guards against zero-variance features instead of producing NaN/Infinity', () => {
    // Every writer has the exact same typeTokenRatio -> variance is 0 for that feature.
    const writers = new Map([
      ['A', vec({ typeTokenRatio: 0.5, meanSentenceLength: 0.1 })],
      ['B', vec({ typeTokenRatio: 0.5, meanSentenceLength: 0.9 })],
    ]);
    const normalized = normalizeVectors(writers);
    expect(Number.isFinite(normalized.get('A')!.typeTokenRatio)).toBe(true);
    expect(Number.isFinite(normalized.get('B')!.typeTokenRatio)).toBe(true);
    expect(Number.isNaN(normalized.get('A')!.typeTokenRatio)).toBe(false);
  });

  it('the population mean of each normalized feature is ~0 (a property of z-scoring)', () => {
    const writers = new Map([
      ['A', vec({ meanSentenceLength: 0.2, exclamationDensity: 0.9 })],
      ['B', vec({ meanSentenceLength: 0.5, exclamationDensity: 0.1 })],
      ['C', vec({ meanSentenceLength: 0.8, exclamationDensity: 0.4 })],
    ]);
    const normalized = normalizeVectors(writers);
    const msl = ['A', 'B', 'C'].map((n) => normalized.get(n)!.meanSentenceLength);
    const meanOfNormalized = msl.reduce((a, b) => a + b, 0) / msl.length;
    expect(meanOfNormalized).toBeCloseTo(0, 10);
  });
});
