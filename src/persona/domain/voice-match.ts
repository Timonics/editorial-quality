/**
 * Voice-match scoring for a drafted article against the writer it was
 * supposed to be drafted "as" (EQ-CE-11/12 P2, bullets 2 and 3 —
 * quantitative voice-matching, and drift-flagging built on top of it).
 *
 * This is a different statistical problem from EQ-CE-10's population
 * collapse gate (distance.ts/style-vector.ts's normalizeVectors): that
 * check asks "are these writers distinguishable from EACH OTHER",
 * comparing many writers' averaged vectors. This asks "does this ONE
 * draft sound like THIS ONE writer's own real work", so the natural
 * baseline is the writer's own article-to-article variance, not a
 * cross-writer population — there may only be one writer in play at
 * drafting time, so there's no "other writers" to normalize against.
 *
 * Deliberately reuses the exact same lesson EQ-CE-10 learned the hard
 * way (see distance.ts's header comment): a fixed distance threshold
 * for "too far" is not calibrated to anything real. Here, the
 * calibration is the writer's own historical spread — how far their
 * own real articles typically sit from their own average voice — and
 * a draft is flagged only if it's a genuine statistical outlier
 * relative to THAT, not against an arbitrary number.
 */

import {
  vectorizeArticle,
  STYLE_VECTOR_KEYS,
  ATTRIBUTION_RE,
  type StyleVector,
} from '../../eq-ce/style-vector';
import { cosineDistance, vectorToArray } from '../../eq-ce/distance';
import type { WriterPersona } from './value-objects/writer-persona.vo';

/**
 * EQ-CE-12's AC literally asks for "citations per 100 words", a
 * different normalization than style-vector.ts's own attributionDensity
 * (attributions per SENTENCE — used by EQ-CE-10's collapse gate and
 * persona descriptions, both already calibrated against it; changing
 * that shared definition would silently invalidate that calibration
 * for a benefit scoped to this one drift check). Per-100-words is also
 * less confounded by sentence-length changes between drafts than a
 * per-sentence count is. Deliberately reported as a plain number here,
 * NOT folded into the sigma/topDeviations machinery: WriterPersona only
 * stores each historical article's already-vectorized StyleVector, not
 * its raw text, so there is no real per-100-words history to compare
 * against yet — reporting a number we can't yet honestly sigma-compare
 * would be worse than just reporting it plainly.
 *
 * Counts ATTRIBUTION_RE matches, not distinct sources — "said... said...
 * said" about one person counts as 3, not 1. That's a real heuristic
 * limitation, not a bug: distinguishing repeated attribution of the same
 * source from three different sources would need real coreference
 * resolution, well beyond this lightweight-regex house style. Named
 * "citation density" to match EQ-CE-12's own AC wording, but it's really
 * attribution-phrase density.
 */
function computeCitationDensityPer100Words(body: string): number {
  const wordCount = body.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount === 0) return 0;
  const citationCount = (body.match(ATTRIBUTION_RE) || []).length;
  return (citationCount / wordCount) * 100;
}

/**
 * Below this many sampled articles, a writer's own within-corpus
 * mean/stddev is too thin to trust as a drift baseline. Matches
 * MIN_POSTS_FOR_PERSONA (writer-corpus.ts) — the same floor already
 * established for "enough real content to say anything about this
 * writer's style at all" applies equally to "enough to say how much
 * that style naturally varies".
 */
export const MIN_ARTICLES_FOR_DRIFT_CHECK = 5;

/**
 * How many standard deviations above a writer's own typical
 * article-to-their-average distance counts as drift. Same value as
 * EQ-CE-10's SIGMA_COLLAPSE_THRESHOLD by analogy (same "genuine
 * statistical outlier" philosophy), kept as a separate constant since
 * this is a different statistical context (within-writer variance
 * over ~5-20 samples, not a cross-writer population) and may need its
 * own calibration once real drafts are scored.
 */
export const DRIFT_SIGMA_THRESHOLD = 2.0;

/** How many of the most-deviating features to surface as human-readable diagnostic detail. */
const TOP_DEVIATING_FEATURES = 5;

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stddev(values: number[]): number {
  const m = mean(values);
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export interface FeatureDeviation {
  feature: keyof StyleVector;
  draftValue: number;
  writerMean: number;
  /** null when there wasn't enough of the writer's own data to estimate a meaningful stddev. */
  sigma: number | null;
}

export interface VoiceMatchResult {
  writerSlug: string;
  /** 1 = identical direction to the writer's own average voice, 0 = orthogonal. */
  similarity: number;
  /** null when writer had < MIN_ARTICLES_FOR_DRIFT_CHECK sampled articles — no statistically meaningful baseline. */
  distanceSigma: number | null;
  driftStatus: 'ok' | 'flagged' | 'insufficient_data';
  /** The features where this draft deviates most from the writer's own historical average, ranked by |sigma| first (nulls last). */
  topDeviations: FeatureDeviation[];
  /** EQ-CE-12 AC: "citations per 100 words". Reported, not sigma-compared — see computeCitationDensityPer100Words's doc comment for why. Null only via scoreVoiceMatchVector's text-free path (tests) — scoreVoiceMatch always sets a real number. */
  citationDensityPer100Words: number | null;
}

/**
 * Score a drafted article's voice against the writer it was drafted
 * "as". `persona` must be the SAME writer the draft was conditioned
 * on — this doesn't re-verify that, it's the caller's job (see
 * DraftArticleUseCase). Thin wrapper around scoreVoiceMatchVector —
 * split out so tests can exercise the actual statistics with
 * hand-constructed vectors instead of reverse-engineering prose that
 * happens to vectorize to a specific value.
 */
export function scoreVoiceMatch(draftBody: string, persona: WriterPersona): VoiceMatchResult {
  return {
    ...scoreVoiceMatchVector(vectorizeArticle(draftBody), persona),
    citationDensityPer100Words: computeCitationDensityPer100Words(draftBody),
  };
}

/**
 * Aggregate "how far from the writer's own average" a StyleVector sits, in
 * the SAME per-feature z-scored units reported by topDeviations — the
 * Euclidean norm of those z-scores, not raw cosine distance.
 *
 * Real bug found 2026-08-21, live, while investigating why a draft stayed
 * flagged after 3 rewrites that specifically fixed every feature named in
 * its own feedback: the previous implementation ran cosineDistance
 * directly on RAW StyleVector values for the aggregate distanceSigma
 * verdict, while topDeviations (what the rewrite loop's feedback actually
 * names) used per-feature z-scores. Those are two different bases. Worse,
 * it's the exact swamping bug distance.ts's own header comment already
 * documents and normalizeVectors() already fixes for the population-level
 * EQ-CE-10 check: raw cosine distance is dominated by large-magnitude
 * structural features (meanSentenceLength, meanParagraphLength,
 * avgWordLength), while small-magnitude but genuinely voice-carrying
 * features (emDashDensity, hedgingDensity, superlativeDensity...) get
 * numerically swamped. A draft could perfectly fix every named deviation
 * and the aggregate gate would barely move, because the gate was
 * dominated by dimensions the feedback never mentioned. Computing both
 * from the same per-feature z-scores makes them consistent: fixing the
 * named features now provably moves the aggregate number.
 */
function aggregateZScoreDistance(
  vector: StyleVector,
  featureStats: Map<keyof StyleVector, { mean: number; std: number }>,
): number {
  let sumSquares = 0;
  for (const key of STYLE_VECTOR_KEYS) {
    const { mean: m, std } = featureStats.get(key)!;
    // Same guard topDeviations uses: a feature with ~zero variance across the writer's
    // own articles carries no discriminating signal either way — skip it rather than
    // divide by near-zero and let one degenerate feature dominate the sum.
    if (std <= 1e-9) continue;
    const z = (vector[key] - m) / std;
    sumSquares += z * z;
  }
  return Math.sqrt(sumSquares);
}

/** The actual scoring logic, decoupled from text parsing — see scoreVoiceMatch. `citationDensityPer100Words` is always null on this path: it's computed from raw text (see computeCitationDensityPer100Words), and this function only ever sees an already-vectorized StyleVector. */
export function scoreVoiceMatchVector(draftVector: StyleVector, persona: WriterPersona): VoiceMatchResult {
  const similarity = 1 - cosineDistance(vectorToArray(draftVector), vectorToArray(persona.styleVector));

  const featureStats = new Map<keyof StyleVector, { mean: number; std: number }>();
  for (const key of STYLE_VECTOR_KEYS) {
    const values = persona.articleVectors.map((v) => v[key]);
    featureStats.set(key, { mean: mean(values), std: stddev(values) });
  }

  const deviations: FeatureDeviation[] = STYLE_VECTOR_KEYS.map((feature) => {
    const { mean: writerMean, std } = featureStats.get(feature)!;
    const draftValue = draftVector[feature];
    const sigma =
      persona.articleVectors.length >= MIN_ARTICLES_FOR_DRIFT_CHECK && std > 1e-9
        ? (draftValue - writerMean) / std
        : null;
    return { feature, draftValue, writerMean, sigma };
  });

  const topDeviations = [...deviations]
    .sort((a, b) => {
      if (a.sigma === null) return 1;
      if (b.sigma === null) return -1;
      return Math.abs(b.sigma) - Math.abs(a.sigma);
    })
    .slice(0, TOP_DEVIATING_FEATURES);

  if (persona.articleVectors.length < MIN_ARTICLES_FOR_DRIFT_CHECK) {
    return {
      writerSlug: persona.writerSlug,
      similarity,
      distanceSigma: null,
      driftStatus: 'insufficient_data',
      topDeviations,
      citationDensityPer100Words: null,
    };
  }

  // Baseline: how far this writer's OWN real articles typically sit from their own average
  // voice, in the same per-feature z-scored units as topDeviations (see
  // aggregateZScoreDistance's doc comment for why this replaced raw cosine distance here).
  const articleDistances = persona.articleVectors.map((v) => aggregateZScoreDistance(v, featureStats));
  const baselineMean = mean(articleDistances);
  const baselineStd = stddev(articleDistances);
  const draftDistance = aggregateZScoreDistance(draftVector, featureStats);
  const distanceSigma = baselineStd > 1e-9 ? (draftDistance - baselineMean) / baselineStd : 0;

  return {
    writerSlug: persona.writerSlug,
    similarity,
    distanceSigma,
    driftStatus: distanceSigma > DRIFT_SIGMA_THRESHOLD ? 'flagged' : 'ok',
    topDeviations,
    citationDensityPer100Words: null,
  };
}
