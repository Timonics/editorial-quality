/**
 * Style vector extraction for the EQ-CE-10 persona sanity check.
 *
 * For each writer's articles, computes an 18-dimensional style vector
 * designed to capture topic-invariant voice characteristics. Cosine
 * distance between two writers' vectors indicates how distinct their
 * voices are — high distance = distinct, low distance = similar.
 *
 * Features (all normalised to [0, 1]):
 *   Structural (4):
 *     1. meanSentenceLength       — mean words per sentence, scaled by 1/50
 *     2. sentenceLengthVariance   — std of sentence lengths, scaled by 1/20
 *     3. meanParagraphLength      — mean words per paragraph, scaled by 1/200
 *     4. sentenceStarterVariety   — entropy of sentence-start distribution / log(N)
 *
 *   Vocabulary (4):
 *     5. typeTokenRatio           — unique words / total words
 *     6. functionWordRatio        — function words / total words
 *     7. avgWordLength            — mean characters per word, scaled by 1/10
 *     8. hapaxRatio               — words used exactly once / total words
 *
 *   Register (2):
 *     9.  contractionRate         — contractions per sentence
 *     10. passiveVoiceMarkers     — passive markers per sentence
 *
 *   Discursive (4):
 *     11. questionDensity         — question marks per sentence
 *     12. emDashDensity           — em-dashes per sentence
 *     13. parentheticalDensity    — parentheticals per sentence
 *     14. exclamationDensity      — exclamation marks per sentence
 *
 *   Sourcing/reporting style (2):
 *     15. attributionDensity      — reporting verbs ("said", "told",
 *                                   "according to") per sentence
 *     16. hedgingDensity          — hedging language ("allegedly",
 *                                   "reportedly", "apparently") per sentence
 *
 *   Rhetorical intensity (2):
 *     17. superlativeDensity      — superlatives ("biggest", "most X") per sentence
 *     18. numberDensity           — numeral sequences per sentence
 *
 * The 4 discursive features capture voice patterns that distinguish
 * writers even when their structural shape is identical — e.g.,
 * "writer A asks rhetorical questions and digresses with em-dashes"
 * vs "writer B uses imperative bullets and never asks". The sourcing/
 * reporting and rhetorical groups (added 2026-08-12, per the original
 * methodology doc's §8 "what would justify revisiting this" — lexical/
 * topic-based features were flagged there as the more durable fix)
 * extend that same idea to journalism-specific voice markers that the
 * original 12 don't touch at all: how a writer sources claims
 * (paraphrase vs hedged), and how much rhetorical intensity they lean
 * on (superlatives, raw numbers).
 *
 * A `quoteDensity` feature (quoted-span frequency) was tried alongside
 * attributionDensity but dropped after live validation: r=0.80 across
 * the 16-writer pilot-site population — the two were mostly capturing the
 * same underlying trait (a direct quote almost always sits next to a
 * reporting verb in this corpus), which double-weights that one
 * factor in the cosine geometry, the exact class of distortion
 * normalizeVectors already exists to prevent. Found by checking
 * pairwise correlation across the new features as a validity step,
 * not by looking at which pairs it flips.
 *
 * References:
 *   - ZIN-5200 / EQ-CE-10 (per-writer persona sanity check)
 *   - PRD §"Risk #5: Per-writer routing doesn't work because the corpus
 *     is undifferentiated. The PoC's P2 has a sanity check for this."
 */

export interface Article {
  readonly author: string;
  readonly title?: string;
  readonly body: string;
  readonly publishedAt?: string;
  /**
   * Outbound external links in this article (different-host links), when
   * the corpus source recorded them. The crawler stores this per article;
   * the live (Calliope) path computes it from the rendered article HTML before stripping.
   * Absent for corpora that predate the signal — callers must treat it as
   * optional, not zero.
   */
  readonly externalLinks?: number;
}

export interface StyleVector {
  // Structural
  meanSentenceLength: number;
  sentenceLengthVariance: number;
  meanParagraphLength: number;
  sentenceStarterVariety: number;
  // Vocabulary
  typeTokenRatio: number;
  functionWordRatio: number;
  avgWordLength: number;
  hapaxRatio: number;
  // Register
  contractionRate: number;
  passiveVoiceMarkers: number;
  // Discursive
  questionDensity: number;
  emDashDensity: number;
  parentheticalDensity: number;
  exclamationDensity: number;
  // Sourcing/reporting style
  attributionDensity: number;
  hedgingDensity: number;
  // Rhetorical intensity
  superlativeDensity: number;
  numberDensity: number;
}

const ZERO_VECTOR: StyleVector = {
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
};

// `g` is required, not optional: body.match() on a non-global regex
// only ever returns the FIRST match in the whole string, silently
// capping contractions/passiveMatches (below) at 1 regardless of how
// many actually occur — found while writing tests for this file.
// Any real article with more than one contraction was being
// systematically undercounted before this fix.
const CONTRACTION_RE =
  /\b\w+'(?:s|t|re|ve|ll|d|m|em)\b|can't|won't|don't|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|couldn't|wouldn't|shouldn't|mightn't|mustn't|shan't|needn't|didn't|doesn't|hadn't|it's|that's|there's|here's|what's|where's|who's|how's|let's/gi;

// Common passive-voice markers (auxiliary forms + past participles).
// This is a rough surface-pattern heuristic, not real grammatical
// passive-voice detection — it will also match some active
// constructions that happen to share the same auxiliary+participle
// shape (e.g. "is shown to be" used as an active copula, not a
// passive). Misclassification is expected on real prose. Accepted
// because the feature is z-score normalized across the writer
// population before use (see normalizeVectors) — a consistent bias
// across all writers doesn't distort relative distance the way an
// inconsistent one would, though it may reduce this specific
// feature's discriminative power. A real fix would need a POS
// tagger, not a regex.
export const PASSIVE_RE = new RegExp(
  '\\b(?:' +
    [
      'is',
      'are',
      'was',
      'were',
      'be',
      'been',
      'being',
      'am',
    ].join('|') +
    ')\\s+(?:\\w+ed|written|made|done|seen|given|taken|known|chosen|shown|built|sent|set|paid|kept|held|left|found|brought|bought|sold|told|said|thought|caught|taught|got|put|read|run|become|begun|broken|come|cut|drawn|drunk|driven|eaten|fallen|flown|forgotten|frozen|grown|hidden|hit|kept|known|laid|led|lost|met|paid|put|read|ridden|rung|risen|said|sought|sent|set|shaken|shone|shot|shown|shut|sung|sunk|sat|slept|spoken|spent|spilt|spread|sprung|stood|stolen|stuck|stung|struck|sworn|swept|swum|swung|taken|taught|torn|told|thought|thrown|understood|woken|worn|won|written)\\b',
  // 'g' is required, not optional — see the CONTRACTION_RE comment
  // above for why (body.match() on a non-global regex only returns
  // the first match, silently capping passiveMatches at 1).
  'gi',
);

// Reporting/attribution verbs — how a writer sources a claim, not
// what the claim is about (topic-invariant, unlike the words being
// quoted).
export const ATTRIBUTION_RE =
  /\b(?:said|told|according to|revealed|added|explained|stated|claimed|argued|noted|confirmed|insisted|admitted|wrote|tweeted|posted|continued|recalled|described|reported|announced|declared|remarked|responded|replied)\b/gi;

// Hedging/caution language — legally and editorially significant for
// crime/tabloid content specifically ("allegedly" vs asserting as fact).
export const HEDGING_RE =
  /\ballegedly\b|\breportedly\b|\bapparently\b|\breputedly\b|\bpurportedly\b|\bsupposedly\b|\brumo(?:u)?red\b|\bsaid to be\b|\bbelieved to be\b|\bunderstood to be\b|\bsources say\b|\bsources claim\b|\bis said to\b/gi;

// Superlatives — a curated list of common tabloid-intensity adjectives
// (deliberately not a bare /\w+est\b/ pattern, which would false-match
// non-superlative words like "interest"/"honest"/"forest"), plus the
// generic "most X"/"least X" construction.
const SUPERLATIVE_WORDS = [
  'best', 'worst', 'biggest', 'smallest', 'greatest', 'latest', 'newest', 'oldest',
  'youngest', 'richest', 'poorest', 'strangest', 'weirdest', 'craziest', 'wildest',
  'hottest', 'coldest', 'fastest', 'slowest', 'tallest', 'shortest', 'largest',
  'tiniest', 'ugliest', 'prettiest', 'funniest', 'saddest', 'happiest', 'scariest',
  'deadliest', 'rarest', 'closest', 'farthest', 'furthest', 'highest', 'lowest',
  'strongest', 'weakest', 'toughest', 'hardest', 'easiest', 'simplest', 'finest', 'nicest',
];
export const SUPERLATIVE_RE = new RegExp(
  `\\b(?:${SUPERLATIVE_WORDS.join('|')})\\b|\\bmost\\s+\\w+|\\bleast\\s+\\w+`,
  'gi',
);

// Numeral sequences (ages, dates, statistics, counts) — some writers
// lean heavily on numbers-as-evidence, others rarely cite one.
export const NUMBER_RE = /\b\d[\d,]*(?:\.\d+)?\b/g;

// English function words — high-frequency closed-class words that
// capture syntactic register (formal vs casual). 174 words covers ~95%
// of typical prose usage.
const FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while', 'until',
  'of', 'in', 'on', 'at', 'to', 'from', 'by', 'with', 'without', 'for', 'about',
  'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing',
  'will', 'would', 'should', 'could', 'may', 'might', 'must', 'can',
  'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she', 'it', 'we', 'they',
  'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'who', 'whom', 'which', 'what', 'whose', 'where', 'when', 'why', 'how',
  'not', 'no', 'nor', 'only', 'also', 'too', 'very', 'so', 'just',
  'and', 'but', 'or', 'yet', 'for', 'nor', 'so',
  'a', 'an', 'the',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as', 'into',
  'that', 'this', 'these', 'those',
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had',
  'do', 'does', 'did',
  'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must',
  'i', 'you', 'he', 'she', 'it', 'we', 'they',
  'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'this', 'that', 'these', 'those',
  'there', 'here', 'where', 'when', 'why', 'how',
  'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such',
  'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very',
  'can', 'will', 'just', 'don', 'should', 'now',
  'about', 'above', 'across', 'after', 'against', 'along', 'among', 'around',
  'before', 'behind', 'below', 'beneath', 'beside', 'between', 'beyond',
  'down', 'during', 'except', 'inside', 'into', 'like', 'near', 'off', 'onto',
  'out', 'outside', 'over', 'past', 'since', 'through', 'throughout',
  'till', 'toward', 'under', 'underneath', 'until', 'upon', 'within', 'without',
]);

/**
 * Tokenise text into lowercase words.
 * Strips punctuation, keeps apostrophes in contractions.
 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s']/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * Split text into sentences (approximate — handles ., !, ?, ...).
 * Empty sentences filtered out.
 */
export function splitSentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by whitespace + capital
  return text
    .replace(/([.!?])\s+/g, '$1\n')
    .split(/\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Split text into paragraphs (separated by blank lines or double newlines).
 */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Shannon entropy of a distribution, in nats.
 * Returns 0 if all values are in a single bucket.
 */
function entropy(distribution: Map<string, number>): number {
  let total = 0;
  for (const count of distribution.values()) total += count;
  if (total === 0) return 0;
  let h = 0;
  for (const count of distribution.values()) {
    if (count === 0) continue;
    const p = count / total;
    h -= p * Math.log(p);
  }
  return h;
}

/**
 * Compute the style vector for a single article.
 */
export function vectorizeArticle(body: string): StyleVector {
  // Normalise typographic quotes (U+2018/2019 apostrophes, U+201C/201D
  // double quotes) to straight quotes before ANY measurement. Modern
  // editorial sites (Kotaku, most CMSes) emit curly quotes, and every
  // apostrophe-dependent metric below (contractionRate first among them)
  // silently reads them as zero — a crawler-derived persona then claims
  // the writer "never contracts" when the source text is full of them,
  // and the voice-match gate chases an unreachable target. The double
  // quotes carry no metric of their own today, but normalising them
  // keeps curly and straight texts measuring identically (same rationale
  // as normalizeForCadenceMatching in drafting-prompts.ts).
  body = body
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
  const sentences = splitSentences(body);
  const paragraphs = splitParagraphs(body);
  const tokens = tokenize(body);

  if (tokens.length === 0 || sentences.length === 0) {
    return { ...ZERO_VECTOR };
  }

  // Sentence lengths (in words)
  const sentWordCounts = sentences.map((s) => tokenize(s).length);
  const meanSent = mean(sentWordCounts);
  const stdSent = stddev(sentWordCounts);

  // Paragraph lengths (in words)
  const paraWordCounts = paragraphs.map((p) => tokenize(p).length);
  const meanPara = mean(paraWordCounts);

  // Vocabulary
  const uniqueWords = new Set(tokens);
  const ttr = uniqueWords.size / tokens.length;

  // Function words
  let functionCount = 0;
  for (const token of tokens) {
    if (FUNCTION_WORDS.has(token)) functionCount++;
  }
  const functionRatio = functionCount / tokens.length;

  // Average word length (characters), and hapax ratio (words used
  // exactly once / total words) — two more vocabulary-richness signals
  // distinct from typeTokenRatio.
  const avgWordLength = mean(tokens.map((t) => t.length));
  const tokenCounts = new Map<string, number>();
  for (const token of tokens) tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
  let hapaxCount = 0;
  for (const count of tokenCounts.values()) if (count === 1) hapaxCount++;
  const hapaxRatio = hapaxCount / tokens.length;

  // Contractions
  const contractions = (body.match(CONTRACTION_RE) || []).length;
  const contractionRate = contractions / sentences.length;

  // Passive voice markers (rough heuristic — count passive constructions
  // across the entire text, divided by sentence count)
  const passiveMatches = (body.match(PASSIVE_RE) || []).length;
  const passiveRate = passiveMatches / sentences.length;

  // Discursive features (per-sentence densities)
  const questionCount = (body.match(/\?/g) || []).length;
  const emDashCount = (body.match(/—|--/g) || []).length;
  const parenCount = (body.match(/\([^)]+\)/g) || []).length;
  const exclCount = (body.match(/!/g) || []).length;
  const questionDensity = questionCount / sentences.length;
  const emDashDensity = emDashCount / sentences.length;
  const parentheticalDensity = parenCount / sentences.length;
  const exclamationDensity = exclCount / sentences.length;

  // Sourcing/reporting style (per-sentence densities)
  const attributionCount = (body.match(ATTRIBUTION_RE) || []).length;
  const hedgingCount = (body.match(HEDGING_RE) || []).length;
  const attributionDensity = attributionCount / sentences.length;
  const hedgingDensity = hedgingCount / sentences.length;

  // Rhetorical intensity (per-sentence densities)
  const superlativeCount = (body.match(SUPERLATIVE_RE) || []).length;
  const numberCount = (body.match(NUMBER_RE) || []).length;
  const superlativeDensity = superlativeCount / sentences.length;
  const numberDensity = numberCount / sentences.length;

  // Sentence-starter entropy
  const starters = new Map<string, number>();
  for (const s of sentences) {
    const sTokens = tokenize(s);
    if (sTokens.length >= 2) {
      const starter = `${sTokens[0]} ${sTokens[1]}`;
      starters.set(starter, (starters.get(starter) ?? 0) + 1);
    } else if (sTokens.length === 1) {
      const starter = sTokens[0];
      starters.set(starter, (starters.get(starter) ?? 0) + 1);
    }
  }
  const h = entropy(starters);
  // Normalise to [0, 1] by dividing by max possible entropy
  // (which is log of the number of starters observed)
  const maxH = starters.size > 1 ? Math.log(starters.size) : 1;
  const starterEntropyNorm = maxH > 0 ? h / maxH : 0;

  return {
    // Structural — normalised by reasonable upper bounds
    meanSentenceLength: Math.min(1, meanSent / 50),
    sentenceLengthVariance: Math.min(1, stdSent / 20),
    meanParagraphLength: Math.min(1, meanPara / 200),
    sentenceStarterVariety: starterEntropyNorm,
    // Vocabulary — already [0, 1], except avgWordLength (scaled below)
    typeTokenRatio: ttr,
    functionWordRatio: functionRatio,
    avgWordLength: Math.min(1, avgWordLength / 10),
    hapaxRatio: hapaxRatio,
    // Register — already [0, 1] in practice
    contractionRate: Math.min(1, contractionRate),
    passiveVoiceMarkers: Math.min(1, passiveRate),
    // Discursive — already [0, 1] in practice
    questionDensity: Math.min(1, questionDensity),
    emDashDensity: Math.min(1, emDashDensity),
    parentheticalDensity: Math.min(1, parentheticalDensity),
    exclamationDensity: Math.min(1, exclamationDensity),
    // Sourcing/reporting style — already [0, 1] in practice
    attributionDensity: Math.min(1, attributionDensity),
    hedgingDensity: Math.min(1, hedgingDensity),
    // Rhetorical intensity — already [0, 1] in practice
    superlativeDensity: Math.min(1, superlativeDensity),
    numberDensity: Math.min(1, numberDensity),
  };
}

/**
 * Average multiple article vectors into one writer-level vector.
 * The 19 features are independent dimensions; simple mean is correct.
 * Iterates generically over ZERO_VECTOR's keys rather than naming all
 * 19 fields twice (reduce + final division) — that hand-written form
 * is exactly what silently drifted out of sync when features were
 * added before; a real risk with a field list this long.
 */
export function averageVectors(vectors: StyleVector[]): StyleVector {
  if (vectors.length === 0) return { ...ZERO_VECTOR };

  const keys = Object.keys(ZERO_VECTOR) as (keyof StyleVector)[];
  const result = { ...ZERO_VECTOR };
  for (const v of vectors) {
    for (const k of keys) result[k] += v[k];
  }
  const n = vectors.length;
  for (const k of keys) result[k] /= n;
  return result;
}

/**
 * Minimum sample size for trimmed-mean aggregation to beat the plain
 * mean. Below this, dropping the two most extreme per-feature values
 * throws away too much of an already thin sample — the plain mean is
 * the more honest estimator there.
 */
export const MIN_VECTORS_FOR_TRIMMED_MEAN = 5;

/**
 * Outlier-robust sibling of averageVectors for the per-writer persona
 * path. The plain mean lets ONE atypical article (a breaking-news
 * short, a liveblog, a quiz post that slipped past the content filter)
 * drag the writer's "average voice" a full standard deviation on every
 * feature it happens to be extreme on. For each feature independently,
 * sort the per-article values and drop the single most extreme on each
 * tail before averaging (trims at most 2/n of the sample). Voice-match
 * drift baselines keep using the RAW per-article vectors — the baseline
 * must reflect the writer's real spread, including their outliers.
 */
export function averageVectorsRobust(vectors: StyleVector[]): StyleVector {
  if (vectors.length < MIN_VECTORS_FOR_TRIMMED_MEAN) return averageVectors(vectors);

  const keys = Object.keys(ZERO_VECTOR) as (keyof StyleVector)[];
  const result = { ...ZERO_VECTOR };
  for (const k of keys) {
    const values = vectors.map((v) => v[k]).sort((a, b) => a - b);
    const trimmed = values.slice(1, -1);
    result[k] = trimmed.reduce((sum, v) => sum + v, 0) / trimmed.length;
  }
  return result;
}

/**
 * Group articles by author and compute one vector per writer.
 */
export function vectorsByWriter(articles: Article[]): Map<string, StyleVector> {
  const byAuthor = new Map<string, Article[]>();
  for (const article of articles) {
    if (!article.author) continue;
    const list = byAuthor.get(article.author) ?? [];
    list.push(article);
    byAuthor.set(article.author, list);
  }
  const result = new Map<string, StyleVector>();
  for (const [author, arts] of byAuthor.entries()) {
    const vectors = arts.map((a) => vectorizeArticle(a.body));
    result.set(author, averageVectors(vectors));
  }
  return result;
}

/** Stable feature list, derived once from ZERO_VECTOR — the single source of truth other modules (e.g. voice-match.ts) iterate by, instead of re-listing all 18 field names and risking drift when a feature is added. */
export const STYLE_VECTOR_KEYS: readonly (keyof StyleVector)[] = Object.keys(ZERO_VECTOR) as (keyof StyleVector)[];

/**
 * Z-score normalize each of the 19 features across a population of
 * writers, before computing cosine distance between them.
 *
 * Why this exists (found live, 2026-08-11, real pilot-site data): the raw
 * features mix two very different scales. Structural features
 * (sentence/paragraph length) are large and get homogenized across
 * writers by a shared house style/editorial template, regardless of
 * who's actually writing. Discursive features (em-dash usage,
 * question/exclamation density) are the ones that actually carry
 * individual voice — real writers showed 20-37% relative differences
 * on these — but their absolute magnitude is 10x+ smaller, so raw
 * cosine distance lets the structural dimensions swamp them entirely.
 * Normalizing first (per feature, mean 0 / std 1 across THIS
 * population) puts every dimension on comparable footing, so the
 * distance that comes out actually reflects voice, not shared
 * template.
 *
 * Population-relative by design: re-run this on a different site's
 * writers and it recalibrates itself, rather than needing a new set
 * of magic normalization constants per site.
 */
export function normalizeVectors(vectors: Map<string, StyleVector>): Map<string, StyleVector> {
  const names = Array.from(vectors.keys());
  if (names.length < 2) return new Map(vectors);

  const stats = new Map<keyof StyleVector, { mean: number; std: number }>();
  for (const key of STYLE_VECTOR_KEYS) {
    const values = names.map((n) => vectors.get(n)![key]);
    const m = mean(values);
    const std = stddev(values);
    // A feature with zero variance across the population carries no
    // discriminating signal either way — guard against /0 rather than
    // let it produce NaN/Infinity.
    stats.set(key, { mean: m, std: std > 1e-9 ? std : 1e-9 });
  }

  const result = new Map<string, StyleVector>();
  for (const name of names) {
    const v = vectors.get(name)!;
    const normalized = {} as StyleVector;
    for (const key of STYLE_VECTOR_KEYS) {
      const { mean: m, std } = stats.get(key)!;
      normalized[key] = (v[key] - m) / std;
    }
    result.set(name, normalized);
  }
  return result;
}
