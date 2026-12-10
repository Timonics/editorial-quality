import {
  ATTRIBUTION_RE,
  HEDGING_RE,
  MIN_VECTORS_FOR_TRIMMED_MEAN,
  NUMBER_RE,
  SUPERLATIVE_RE,
  splitParagraphs,
  splitSentences,
  tokenize,
  type Article,
} from '../../eq-ce/style-vector';

/**
 * A writer's measured voice targets — the RAW units an LLM can actually
 * aim at, which the normalized StyleVector cannot provide (its features
 * are scaled/capped to [0,1]: meanSentenceLength = words/50 capped at 1,
 * densities capped at 1 per sentence — past the cap the real value is
 * unrecoverable).
 *
 * Rendered into the drafting system prompt as a MEASURED VOICE TARGETS
 * block next to the prose persona description: the prose says "writes
 * short, punchy sentences"; these numbers say "sentences: ~11 words".
 * The model gets both forms, and the voice-match drift check judges the
 * result against the same quantities.
 *
 * Rates are expressed per 200 words (the same unit the em-dash cap
 * already uses in buildCadenceRulesBlock) so every cadence number in the
 * prompt is in one comparable unit; contractions are per 100 words
 * because that is the natural reading density for that feature.
 *
 * Aggregated with the same trimmed mean as the persona's style vector
 * (one outlier article must not set the target), over the SAME filtered
 * sample the persona was built from.
 */
export interface VoiceTargets {
  /** Mean words per sentence across the writer's sample. */
  readonly avgSentenceWords: number;
  /** Mean words per paragraph across the writer's sample. */
  readonly avgParagraphWords: number;
  /** Contractions ("it's", "don't") per 100 words. */
  readonly contractionsPer100Words: number;
  readonly questionsPer200Words: number;
  readonly emDashesPer200Words: number;
  readonly parentheticalsPer200Words: number;
  readonly exclamationsPer200Words: number;
  readonly hedgesPer200Words: number;
  readonly superlativesPer200Words: number;
  readonly numeralsPer200Words: number;
  readonly attributionsPer200Words: number;
}

/** One article's raw measurements, before aggregation. */
interface RawArticleTargets {
  avgSentenceWords: number;
  avgParagraphWords: number;
  contractionsPer100Words: number;
  questionsPer200Words: number;
  emDashesPer200Words: number;
  parentheticalsPer200Words: number;
  exclamationsPer200Words: number;
  hedgesPer200Words: number;
  superlativesPer200Words: number;
  numeralsPer200Words: number;
  attributionsPer200Words: number;
}

const RAW_KEYS = [
  'avgSentenceWords',
  'avgParagraphWords',
  'contractionsPer100Words',
  'questionsPer200Words',
  'emDashesPer200Words',
  'parentheticalsPer200Words',
  'exclamationsPer200Words',
  'hedgesPer200Words',
  'superlativesPer200Words',
  'numeralsPer200Words',
  'attributionsPer200Words',
] as const;

function mean(values: number[]): number {
  // Sentinel review: guard the empty input — mean([]) would be NaN, and a
  // NaN voice target would flow into the system prompt ("~NaN words").
  // Zero-word samples gate to 0 here; the prompt renderer also coerces
  // any non-finite value to 0 as a second line of defense.
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Measures one article's raw targets. Em-dash counting mirrors
 * countEmDashes in the persona use case (literal + entity forms) so the
 * prompt's "measured average" line and the em-dash CAP derived from the
 * same corpus tell one consistent story.
 */
function measureArticle(body: string): RawArticleTargets {
  const sentences = splitSentences(body);
  const paragraphs = splitParagraphs(body);
  const tokens = tokenize(body);
  const words = tokens.length;
  const normalized = body
    .replace(/&mdash;/gi, '—')
    .replace(/&#8212;/g, '—')
    .replace(/&#x2014;/gi, '—');
  const safeDiv = (n: number, per: number) => (words > 0 ? (n / words) * per : 0);
  return {
    avgSentenceWords: sentences.length > 0 ? mean(sentences.map((s) => tokenize(s).length)) : 0,
    avgParagraphWords: paragraphs.length > 0 ? mean(paragraphs.map((p) => tokenize(p).length)) : 0,
    contractionsPer100Words: safeDiv((normalized.match(CONTRACTION_MEASURE_RE) || []).length, 100),
    questionsPer200Words: safeDiv((normalized.match(/\?/g) || []).length, 200),
    emDashesPer200Words: safeDiv((normalized.match(/—|--/g) || []).length, 200),
    parentheticalsPer200Words: safeDiv((normalized.match(/\([^)]+\)/g) || []).length, 200),
    exclamationsPer200Words: safeDiv((normalized.match(/!/g) || []).length, 200),
    hedgesPer200Words: safeDiv((normalized.match(HEDGING_RE) || []).length, 200),
    superlativesPer200Words: safeDiv((normalized.match(SUPERLATIVE_RE) || []).length, 200),
    numeralsPer200Words: safeDiv((normalized.match(NUMBER_RE) || []).length, 200),
    attributionsPer200Words: safeDiv((normalized.match(ATTRIBUTION_RE) || []).length, 200),
  };
}

// LOCAL measure-only copy of the contraction pattern: vectorizeArticle's
// exported CONTRACTION_RE is a mutable (lastIndex-carrying) /g regex
// shared by reference — body.match() with /g is safe (it resets lastIndex),
// but a module-local literal keeps this file independent of that shared
// state. Keep the pattern in sync with style-vector.ts if it changes.
const CONTRACTION_MEASURE_RE =
  /\b\w+'(?:s|t|re|ve|ll|d|m|em)\b|can't|won't|don't|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|couldn't|wouldn't|shouldn't|mightn't|mustn't|shan't|needn't|didn't|doesn't|hadn't|it's|that's|there's|here's|what's|where's|who's|how's|let's/gi;

/**
 * Aggregates a writer's voice targets over their (already content-filtered)
 * sample: per-article raw measurements, then a trimmed mean per target —
 * drops one extreme on each tail per target once the sample has
 * >= MIN_VECTORS_FOR_TRIMMED_MEAN articles. Empty sample yields all-zero
 * targets (callers gate sample size long before this).
 */
export function computeVoiceTargets(articles: readonly Article[]): VoiceTargets {
  const measured = articles.map((a) => measureArticle(a.body));
  if (measured.length === 0) {
    return Object.fromEntries(RAW_KEYS.map((k) => [k, 0])) as unknown as VoiceTargets;
  }
  if (measured.length < MIN_VECTORS_FOR_TRIMMED_MEAN) {
    const out = {} as Record<(typeof RAW_KEYS)[number], number>;
    for (const k of RAW_KEYS) out[k] = mean(measured.map((m) => m[k]));
    return out;
  }
  const out = {} as Record<(typeof RAW_KEYS)[number], number>;
  for (const k of RAW_KEYS) {
    const values = measured.map((m) => m[k]).sort((a, b) => a - b);
    const trimmed = values.slice(1, -1);
    out[k] = trimmed.reduce((sum, v) => sum + v, 0) / trimmed.length;
  }
  return out;
}
