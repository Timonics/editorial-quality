import {
  scoreVoiceMatch,
  scoreVoiceMatchVector,
  MIN_ARTICLES_FOR_DRIFT_CHECK,
  DRIFT_SIGMA_THRESHOLD,
} from './voice-match';
import type { StyleVector } from '../../eq-ce/style-vector';
import { averageVectors } from '../../eq-ce/style-vector';
import type { WriterPersona } from './value-objects/writer-persona.vo';

/** Base vector with every feature at 0 — tests override only what they need. Matches distance.spec.ts's helper. */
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

function persona(articleVectors: StyleVector[], overrides: Partial<WriterPersona> = {}): WriterPersona {
  return {
    writerSlug: 'test-writer',
    writerName: 'Test Writer',
    articleCount: articleVectors.length,
    styleVector: averageVectors(articleVectors),
    description: 'irrelevant for these tests',
    articleVectors,
    // Default to the same fallback density the production code uses for a
    // writer with insufficient corpus — keeps these voice-match tests
    // independent of any per-writer signal.
    emDashDensityPer200Words: 0.8,
    // No link signal by default — keeps these voice-match tests
    // independent of the external-links persona field.
    externalLinksPerArticle: null,
    // Persona hardening fields — neutral defaults; voice-match doesn't
    // consume them.
    voiceTargets: {
      avgSentenceWords: 0, avgParagraphWords: 0, contractionsPer100Words: 0, questionsPer200Words: 0,
      emDashesPer200Words: 0, parentheticalsPer200Words: 0, exclamationsPer200Words: 0, hedgesPer200Words: 0,
      superlativesPer200Words: 0, numeralsPer200Words: 0, attributionsPer200Words: 0,
    },
    confidence: 'low',
    // Phase 2 corpus routing — defaults to Calliope here; tests that need
    // crawler-source personas override via `corpusSource: 'crawler'`.
    corpusSource: 'calliope',
    crawlerMetadata: null,
    ...overrides,
  };
}

describe('scoreVoiceMatchVector', () => {
  it('reports insufficient_data below MIN_ARTICLES_FOR_DRIFT_CHECK, never a fake sigma', () => {
    const thinPersona = persona([
      vec({ meanSentenceLength: 0.5 }),
      vec({ meanSentenceLength: 0.5 }),
      vec({ meanSentenceLength: 0.5 }),
    ]);
    expect(thinPersona.articleVectors.length).toBeLessThan(MIN_ARTICLES_FOR_DRIFT_CHECK);
    const result = scoreVoiceMatchVector(vec({ meanSentenceLength: 0.9 }), thinPersona);
    expect(result.driftStatus).toBe('insufficient_data');
    expect(result.distanceSigma).toBeNull();
    // Similarity is still meaningful even without a drift verdict.
    expect(result.similarity).toBeGreaterThan(0);
    expect(result.topDeviations.every((d) => d.sigma === null)).toBe(true);
  });

  it('similarity is 1.0 for a draft identical to the writer\'s average voice', () => {
    const p = persona([
      vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }),
      vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }),
      vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }),
      vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }),
      vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }),
    ]);
    const result = scoreVoiceMatchVector(vec({ meanSentenceLength: 0.4, typeTokenRatio: 0.6 }), p);
    expect(result.similarity).toBeCloseTo(1, 10);
    expect(result.driftStatus).toBe('ok');
    expect(result.distanceSigma).toBeCloseTo(0, 10);
  });

  it('does not flag a draft that falls within the writer\'s own natural variance', () => {
    // 5 real-ish articles that vary a bit on their own -- distance from
    // their own average is never exactly 0, establishing a real baseline stddev.
    const p = persona([
      vec({ meanSentenceLength: 0.30, typeTokenRatio: 0.55 }),
      vec({ meanSentenceLength: 0.35, typeTokenRatio: 0.58 }),
      vec({ meanSentenceLength: 0.40, typeTokenRatio: 0.60 }),
      vec({ meanSentenceLength: 0.45, typeTokenRatio: 0.62 }),
      vec({ meanSentenceLength: 0.50, typeTokenRatio: 0.65 }),
    ]);
    // A draft squarely inside that same range should read as ordinary variation, not drift.
    const result = scoreVoiceMatchVector(vec({ meanSentenceLength: 0.42, typeTokenRatio: 0.61 }), p);
    expect(result.driftStatus).toBe('ok');
    expect(result.distanceSigma).not.toBeNull();
    expect(result.distanceSigma!).toBeLessThanOrEqual(DRIFT_SIGMA_THRESHOLD);
  });

  it('flags a draft that is a genuine statistical outlier relative to the writer\'s own spread', () => {
    // 5 articles tightly clustered (low natural variance) around one voice...
    const p = persona([
      vec({ meanSentenceLength: 0.20, typeTokenRatio: 0.50, hedgingDensity: 0.05 }),
      vec({ meanSentenceLength: 0.21, typeTokenRatio: 0.51, hedgingDensity: 0.04 }),
      vec({ meanSentenceLength: 0.19, typeTokenRatio: 0.49, hedgingDensity: 0.06 }),
      vec({ meanSentenceLength: 0.20, typeTokenRatio: 0.50, hedgingDensity: 0.05 }),
      vec({ meanSentenceLength: 0.21, typeTokenRatio: 0.52, hedgingDensity: 0.04 }),
    ]);
    // ...and a draft that reads nothing like it on multiple dimensions at once.
    const wildDraft = vec({ meanSentenceLength: 0.95, typeTokenRatio: 0.10, hedgingDensity: 0.9, exclamationDensity: 0.9 });
    const result = scoreVoiceMatchVector(wildDraft, p);
    expect(result.driftStatus).toBe('flagged');
    expect(result.distanceSigma).not.toBeNull();
    expect(result.distanceSigma!).toBeGreaterThan(DRIFT_SIGMA_THRESHOLD);
  });

  it('topDeviations is sorted by |sigma| descending, capped, with nulls last', () => {
    const p = persona([
      vec({ meanSentenceLength: 0.50, typeTokenRatio: 0.50, hedgingDensity: 0.50, questionDensity: 0.50 }),
      vec({ meanSentenceLength: 0.51, typeTokenRatio: 0.49, hedgingDensity: 0.51, questionDensity: 0.49 }),
      vec({ meanSentenceLength: 0.49, typeTokenRatio: 0.51, hedgingDensity: 0.49, questionDensity: 0.51 }),
      vec({ meanSentenceLength: 0.50, typeTokenRatio: 0.50, hedgingDensity: 0.50, questionDensity: 0.50 }),
      vec({ meanSentenceLength: 0.51, typeTokenRatio: 0.49, hedgingDensity: 0.51, questionDensity: 0.49 }),
    ]);
    // hedgingDensity deviates the most, meanSentenceLength a little, everything else untouched.
    const draft = vec({ meanSentenceLength: 0.52, typeTokenRatio: 0.50, hedgingDensity: 0.95, questionDensity: 0.50 });
    const result = scoreVoiceMatchVector(draft, p);
    expect(result.topDeviations.length).toBeLessThanOrEqual(5);
    expect(result.topDeviations[0].feature).toBe('hedgingDensity');
    // Every returned sigma should be in non-increasing |sigma| order.
    const sigmas = result.topDeviations.map((d) => (d.sigma === null ? -1 : Math.abs(d.sigma)));
    for (let i = 1; i < sigmas.length; i++) {
      expect(sigmas[i]).toBeLessThanOrEqual(sigmas[i - 1]);
    }
  });

  it('flags drift dominated by a small-magnitude feature the writer is unusually consistent on, even when a large-magnitude feature only drifts within its own normal (wide) range — regression for the raw-cosine swamping bug found 2026-08-21', () => {
    // This writer's sentence length swings naturally and widely (0.20-0.50) — real,
    // ordinary variation. But their hedgingDensity is razor-tight (0.020-0.024): this
    // writer essentially never hedges, consistently, across every sampled article.
    const p = persona([
      vec({ meanSentenceLength: 0.20, hedgingDensity: 0.020 }),
      vec({ meanSentenceLength: 0.50, hedgingDensity: 0.024 }),
      vec({ meanSentenceLength: 0.30, hedgingDensity: 0.022 }),
      vec({ meanSentenceLength: 0.45, hedgingDensity: 0.021 }),
      vec({ meanSentenceLength: 0.35, hedgingDensity: 0.023 }),
    ]);
    // Draft: sentence length (0.40) sits comfortably inside the writer's own normal
    // 0.20-0.50 range. hedgingDensity (0.12) is 5-6x this writer's own typical value —
    // a genuine, real voice violation — but tiny in absolute/raw magnitude next to the
    // sentence-length dimension. Raw cosine distance (dominated by the large-magnitude
    // structural feature) would barely register this; z-scored aggregation must.
    const draft = vec({ meanSentenceLength: 0.40, hedgingDensity: 0.12 });
    const result = scoreVoiceMatchVector(draft, p);
    expect(result.driftStatus).toBe('flagged');
    expect(result.distanceSigma).not.toBeNull();
    expect(result.distanceSigma!).toBeGreaterThan(DRIFT_SIGMA_THRESHOLD);
    // And the named "why" (topDeviations) must agree with the aggregate verdict —
    // hedgingDensity, not meanSentenceLength, should be the dominant named deviation.
    expect(result.topDeviations[0].feature).toBe('hedgingDensity');
  });

  it('a feature with zero variance across the writer\'s own articles reports sigma null, not NaN/Infinity', () => {
    const p = persona([
      vec({ meanSentenceLength: 0.5, emDashDensity: 0 }),
      vec({ meanSentenceLength: 0.5, emDashDensity: 0 }),
      vec({ meanSentenceLength: 0.5, emDashDensity: 0 }),
      vec({ meanSentenceLength: 0.5, emDashDensity: 0 }),
      vec({ meanSentenceLength: 0.5, emDashDensity: 0 }),
    ]);
    const result = scoreVoiceMatchVector(vec({ meanSentenceLength: 0.5, emDashDensity: 0.8 }), p);
    const emDash = result.topDeviations.find((d) => d.feature === 'emDashDensity');
    // emDashDensity never varies in the corpus -> guarded, not a divide-by-zero NaN.
    if (emDash) {
      expect(emDash.sigma).toBeNull();
    }
  });

  it('citationDensityPer100Words is null on the text-free vector path — there is no raw text to count citations in', () => {
    const p = persona([vec(), vec(), vec(), vec(), vec()]);
    const result = scoreVoiceMatchVector(vec(), p);
    expect(result.citationDensityPer100Words).toBeNull();
  });
});

describe('scoreVoiceMatch', () => {
  function fivePlainArticlesPersona(): WriterPersona {
    return persona([vec(), vec(), vec(), vec(), vec()]);
  }

  it('computes citations per 100 words (EQ-CE-12 AC), not per sentence', () => {
    // Exactly 2 attribution matches ("said", "according to") in exactly 20 words -> 2/20 * 100 = 10.
    const body =
      'One two three four five six seven eight nine ten she said eleven twelve according to sources ' +
      'thirteen fourteen fifteen.';
    const result = scoreVoiceMatch(body, fivePlainArticlesPersona());
    expect(result.citationDensityPer100Words).toBeCloseTo(10, 5);
  });

  it('is 0 for a draft with no attribution language at all, not null', () => {
    const result = scoreVoiceMatch('Just plain prose with no sourcing language whatsoever in it.', fivePlainArticlesPersona());
    expect(result.citationDensityPer100Words).toBe(0);
  });

  it('is 0, not NaN/Infinity, for empty input', () => {
    const result = scoreVoiceMatch('', fivePlainArticlesPersona());
    expect(result.citationDensityPer100Words).toBe(0);
  });
});
