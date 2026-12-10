/**
 * The 15 fully-mechanical EQ metrics (zero LLM cost) — see
 * scoring.port.ts's doc comment for the 6 that need real semantic
 * judgment instead (llm-judge-schema.ts). All formulas/targets here
 * are documented, adjustable constants, not settled science — expect
 * to recalibrate once real scored drafts exist to look at.
 *
 * Batch B4 added three metrics on top of the original 12:
 *   - em_dash_density (STRUCTURE_FLOW, also in the hard cadence pass-bar)
 *   - ai_hallmark_hits (EDITORIAL, soft signal, never zeroes the score)
 *   - external_link_count (SOURCES_EVIDENCE, target >= MIN_EXTERNAL_LINKS)
 */
import {
  ATTRIBUTION_RE,
  NUMBER_RE,
  PASSIVE_RE,
  splitParagraphs,
  tokenize,
} from '../../eq-ce/style-vector';
import {
  CADENCE_EM_DASH_CEILING,
  HARD_OPENER_PHRASES,
  normalizeForCadenceMatching,
} from '../../drafting/domain/drafting-prompts';
import { extractCitedUrls } from '../../drafting/domain/evidence-grounding';
import { findAiHallmarkHits } from './ai-hallmarks';
import { splitSentencesGuarded } from './sentence-split-guarded';
import { stripMarkdown } from './strip-markdown';
import { countSyllables } from './syllables';
import { scoreTargetRange, type TargetRange } from './target-range';
import type { CadenceTargets } from './cadence-targets';
import type { MetricResult, PassBarFailure, PassBarResult, ScorableArticle } from './ports/scoring.port';

/**
 * Minimum absolute http(s) links to sources outside the blog's own host
 * (batch B4, external_link_count). Feeds both the metric target range
 * and the revise-loop condition in DraftArticleUseCase. Real reporting
 * links out; a draft with zero outbound links is a structural tell.
 */
export const MIN_EXTERNAL_LINKS = 3;

/** Max offending sentences quoted in em-dash revise feedback. */
export const MAX_EM_DASH_FEEDBACK_SENTENCES = 5;

const RANGES: Record<string, TargetRange> = {
  average_sentence_length: { hardFloor: 3, targetMin: 12, targetMax: 20, hardCeiling: 45 },
  average_paragraph_length: { hardFloor: 5, targetMin: 40, targetMax: 80, hardCeiling: 250 },
  readability_grade: { hardFloor: 2, targetMin: 6, targetMax: 10, hardCeiling: 16 },
  flesch_reading_ease: { hardFloor: 20, targetMin: 60, targetMax: 80, hardCeiling: 100 },
  passive_voice_ratio: { hardFloor: 0, targetMin: 0, targetMax: 0.1, hardCeiling: 0.4 },
  jargon_density: { hardFloor: 0, targetMin: 0, targetMax: 0.12, hardCeiling: 0.35 },
  source_count_score: { hardFloor: 0, targetMin: 2, targetMax: 5, hardCeiling: null },
  quote_count_score: { hardFloor: 0, targetMin: 1, targetMax: 3, hardCeiling: 6 },
  content_length_score: { hardFloor: 150, targetMin: 600, targetMax: 1200, hardCeiling: 2000 },
  paragraph_balance_cv: { hardFloor: 0, targetMin: 0.3, targetMax: 0.7, hardCeiling: 1.2 },
  lead_length: { hardFloor: 5, targetMin: 25, targetMax: 60, hardCeiling: 120 },
  metadata_description_length: { hardFloor: 0, targetMin: 120, targetMax: 155, hardCeiling: 320 },
  metadata_tag_count: { hardFloor: 0, targetMin: 3, targetMax: 8, hardCeiling: null },
  metadata_title_length: { hardFloor: 0, targetMin: 50, targetMax: 60, hardCeiling: 80 },
  metadata_excerpt_length: { hardFloor: 0, targetMin: 80, targetMax: 200, hardCeiling: 400 },
  // Batch B4: em-dashes per 200 words. Target band [0, CADENCE_EM_DASH_CEILING]
  // mirrors the prompt-level hard cap; hardCeiling at 2x the cap is the
  // scoreTargetRange "back to 0" point for runaway density. hardFloor is -1
  // (not 0) because 0 em-dashes is a PERFECT score — the usual
  // `raw <= hardFloor -> 0` shape would zero it.
  em_dash_density: {
    hardFloor: -1,
    targetMin: 0,
    targetMax: CADENCE_EM_DASH_CEILING,
    hardCeiling: CADENCE_EM_DASH_CEILING * 2,
  },
  // Batch B4: absolute http(s) links excluding the blog's own host. Below the
  // target the score ramps linearly from 0; at/above MIN_EXTERNAL_LINKS it
  // plateaus at 100 (hardCeiling: null — more outbound links are not a
  // defect). raw = 0 maps to score 0 on purpose: a researched article that
  // links out nowhere is a real evidence-gap signal.
  external_link_count: { hardFloor: 0, targetMin: MIN_EXTERNAL_LINKS, targetMax: 25, hardCeiling: null },
};

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length);
}

function countMatches(text: string, re: RegExp): number {
  // .match() with a global regex does NOT rely on/mutate a shared
  // lastIndex across calls the way .test()/.exec() would — safe to
  // reuse the exported style-vector.ts regex constants directly.
  return (text.match(re) ?? []).length;
}

/** Splits a sentence into words with ORIGINAL casing preserved — tokenize() in style-vector.ts lowercases, which loses the proper-noun signal jargon_density needs. */
function wordsPreserveCase(text: string): string[] {
  return text
    .replace(/[^\w\s']/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

function metric(name: string, category: MetricResult['category'], rawValue: number, normalizedScore: number): MetricResult {
  return { name, category, rawValue, normalizedScore };
}

/**
 * The target range for a metric: the fixed one, except that the writer's own sentence and paragraph lengths
 * replace the generic bands when the caller knows them (see cadence-targets.ts).
 */
export function rangeFor(metricName: string, cadence?: CadenceTargets | null): TargetRange | undefined {
  const fixed = RANGES[metricName];
  if (!fixed || !cadence) return fixed;
  const band = metricName === 'average_sentence_length' ? cadence.sentence : metricName === 'average_paragraph_length' ? cadence.paragraph : null;
  if (!band) return fixed;
  return {
    hardFloor: Math.min(fixed.hardFloor, band.min / 2),
    targetMin: band.min,
    targetMax: band.max,
    hardCeiling: fixed.hardCeiling === null ? null : Math.max(fixed.hardCeiling, band.max * 2),
  };
}

export function computeMechanicalMetrics(article: ScorableArticle, cadence?: CadenceTargets | null): MetricResult[] {
  const plainBody = stripMarkdown(article.body);
  const sentences = splitSentencesGuarded(plainBody);
  const paragraphs = splitParagraphs(plainBody);
  const words = tokenize(plainBody);

  const sentenceCount = Math.max(sentences.length, 1);
  const wordCount = words.length;
  const syllableCount = words.reduce((sum, w) => sum + countSyllables(w), 0);

  const avgSentenceLength = wordCount / sentenceCount;
  const avgParagraphLength = paragraphs.length > 0 ? wordCount / paragraphs.length : 0;

  const wordsPerSentence = wordCount / sentenceCount;
  const syllablesPerWord = wordCount > 0 ? syllableCount / wordCount : 0;
  const fleschReadingEase = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;
  const readabilityGrade = 0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59;

  const passiveVoiceRatio = countMatches(plainBody, PASSIVE_RE) / sentenceCount;

  const jargonDensity = computeJargonDensity(sentences, plainBody, wordCount);

  const leadPresence = computeLeadPresence(paragraphs[0] ?? '');
    // Compute the raw CV separately so computePassBar (Ticket 3) can gate on
    // the actual coefficient-of-variation (target [0.3, 0.7]), not on the
    // 0-100 normalized score that paragraphBalance exposes. Without this
    // split, the pass-bar would either always pass (cv scale 0.3-0.7 read
    // against a 0-100 score) or always fail. We store both: the score is
    // the operator-facing metric, the cv is the pass-bar input.
    const paragraphBalanceCv = computeParagraphBalanceCv(paragraphs);
    const paragraphBalance = computeParagraphBalance(paragraphs);

  const sourceCount = article.sources.length;
  const quoteCount = computeAttributedQuoteDensity(plainBody, wordCount);

  const metadataCompleteness = computeMetadataCompleteness(article);

  // Batch B4 signals:
  //  - em-dash density per 200 words (matches the prompt-level per-writer cap
  //    formula's global ceiling, CADENCE_EM_DASH_CEILING).
  //  - AI-hallmark hits (banned phrases + hard mirror constructions) — the
  //    count is the metric; detection detail lives in ai-hallmarks.ts.
  //  - outbound external links (absolute http(s) excluding the blog's own
  //    host, when the scoring input carries site context).
  const emDashDensity = wordCount > 0 ? (countMatches(plainBody, /\u2014/g) / wordCount) * 200 : 0;
  const aiHallmarkHits = findAiHallmarkHits(article.body);
  const externalLinkCount = countExternalLinks(article.body, article.site);

  return [
      metric('average_sentence_length', 'CLARITY_READABILITY', avgSentenceLength, scoreTargetRange(avgSentenceLength, rangeFor('average_sentence_length', cadence)!)),
      metric('average_paragraph_length', 'CLARITY_READABILITY', avgParagraphLength, scoreTargetRange(avgParagraphLength, rangeFor('average_paragraph_length', cadence)!)),
      metric('readability_grade', 'CLARITY_READABILITY', readabilityGrade, scoreTargetRange(readabilityGrade, RANGES.readability_grade)),
      metric('flesch_reading_ease', 'CLARITY_READABILITY', fleschReadingEase, scoreTargetRange(fleschReadingEase, RANGES.flesch_reading_ease)),
      metric('passive_voice_ratio', 'CLARITY_READABILITY', passiveVoiceRatio, scoreTargetRange(passiveVoiceRatio, RANGES.passive_voice_ratio)),
      metric('jargon_density', 'CLARITY_READABILITY', jargonDensity, scoreTargetRange(jargonDensity, RANGES.jargon_density)),
      metric('lead_presence_score', 'STRUCTURE_FLOW', leadPresence, leadPresence),
      metric('paragraph_balance_score', 'STRUCTURE_FLOW', paragraphBalance, paragraphBalance),
      // Raw CV exposed so computePassBar can compare against the target range
      // [0.3, 0.7] — Ticket 3 + 8. NOT included in the 15-metric operator-facing
      // count (see local-eq-scoring.adapter.ts's "15 operator-visible"
      // wording); it IS part of the 16-entry metrics array this function
      // returns, exposed only to the internal pass-bar gate.
      metric('paragraph_balance_cv', 'STRUCTURE_FLOW', paragraphBalanceCv, paragraphBalanceCv),
      // Batch B4 cadence pass-bar member (em_dash_density) sits with the other
      // STRUCTURE_FLOW cadence metrics.
      metric('em_dash_density', 'STRUCTURE_FLOW', emDashDensity, scoreTargetRange(emDashDensity, RANGES.em_dash_density)),
      metric('source_count_score', 'SOURCES_EVIDENCE', sourceCount, scoreTargetRange(sourceCount, RANGES.source_count_score)),
      metric('quote_count_score', 'SOURCES_EVIDENCE', quoteCount, scoreTargetRange(quoteCount, RANGES.quote_count_score)),
      metric('external_link_count', 'SOURCES_EVIDENCE', externalLinkCount, scoreTargetRange(externalLinkCount, RANGES.external_link_count)),
      metric('ai_hallmark_hits', 'EDITORIAL', aiHallmarkHits.length, aiHallmarkHits.length === 0 ? 100 : Math.max(0, 100 - 40 * aiHallmarkHits.length)),
      metric('content_length_score', 'EDITORIAL', wordCount, scoreTargetRange(wordCount, RANGES.content_length_score)),
      metric('metadata_completeness_score', 'SEO', metadataCompleteness, metadataCompleteness),
    ];
  }

  /**
   * The set of metric names that participate in the hard cadence pass-bar.
   * Each is checked against its RANGES targetMin..targetMax window: if the
   * raw value falls OUTSIDE that window, the metric fails and a PassBarFailure
   * is emitted with an actionable reason.
   *
   * Why these four and not the others:
   *   - paragraph_balance_cv catches uniform-paragraph AI voice (Ticket 3).
   *   - average_sentence_length catches AI-style sentence-length clustering
   *     (every sentence ~25-30 words reads as templated).
   *   - average_paragraph_length catches both single-paragraph walls of
   *     text and over-fragmented one-sentence-per-paragraph structures.
   *   - em_dash_density (batch B4) catches the appositive-set-off em-dash
   *     clustering that reads as AI cadence; the cap is the global
   *     CADENCE_EM_DASH_CEILING the prompt layer already enforces per
   *     writer. The revise loop additionally quotes the offending
   *     sentences (DraftArticleUseCase).
   *
   * Metrics intentionally NOT in the pass-bar (kept as soft signals):
   *   - readability_grade, flesch_reading_ease — both are linear functions
   *     of the same two ratios (words/sentence, syllables/word); gating on
   *     both would double-count the same underlying signal. Sentence
   *     length is already covered by average_sentence_length.
   *   - passive_voice_ratio, jargon_density — content-quality signals,
   *     not voice-cadence signals. A draft can have 15% passive voice
   *     without sounding AI.
   *   - source_count_score, quote_count_score, external_link_count —
   *     factual-evidence signals, not cadence. external_link_count feeds
   *     the revise-loop condition directly instead.
   *   - ai_hallmark_hits — deliberately SOFT: hits keep the revise loop
   *     running via a dedicated repair budget but never clamp the score,
   *     so a single false-positive phrase cannot zero an otherwise good
   *     draft (batch B4 contract).
   *   - content_length_score — easy to satisfy; not a voice tell.
   *   - lead_length — already has its own generic-opener check via
   *     BANNED_PHRASES in computeLeadPresence (hard fail inside the
   *     opener sub-score, soft on overall lead_score).
   *   - metadata_* — SEO signals, not voice tells.
   *
   * The pass-bar result is a SINGLE verdict across all four rules — any
   * one failure = pass === false.
   */
  const CADENCE_PASS_BAR_METRICS = [
    'paragraph_balance_cv',
    'average_sentence_length',
    'average_paragraph_length',
    'em_dash_density',
  ] as const;

  /**
   * Builds the human-readable failure reason for a single pass-bar
   * violation. The reason text is what the rewrite loop surfaces to the
   * LLM (Ticket 5) and what the operator dashboard shows (Ticket 6) — it
   * must be SPECIFIC and ACTIONABLE, not generic ("cadence failed").
   *
   * Centralized here so every consumer reads from one source of truth;
   * the wording has been calibrated to the cadence block the LLM was
   * told in buildSystemPrompt, so the model gets feedback in language
   * that matches the rules it was given.
   *
   * Exported (not module-private) so the spec can directly test the
   * exhaustive-check contract. Sentinel review [NIT]: the default arm
   * throws via a `never` assignment when an unknown metric name reaches
   * it, so adding a metric to CADENCE_PASS_BAR_METRICS without extending
   * the switch fails at compile time AND at runtime.
   */
  export function buildPassBarReason(
    metricName: (typeof CADENCE_PASS_BAR_METRICS)[number],
    observed: number,
    range: TargetRange,
  ): string {
    const target = `[${range.targetMin}, ${range.targetMax}]`;
    switch (metricName) {
      case 'paragraph_balance_cv':
        if (observed < range.targetMin) {
          return `Paragraph lengths are too uniform (CV = ${observed.toFixed(2)}, target ${target}). AI drafts produce paragraphs of nearly identical length; vary them — short (20-40 words) for emphasis, longer (80-120) for detail.`;
        }
        return `Paragraph lengths are too varied (CV = ${observed.toFixed(2)}, target ${target}). Some paragraphs are far longer than others; normalize within the target band.`;
      case 'average_sentence_length': {
        if (observed < range.targetMin) {
          return `Sentences are too short on average (${observed.toFixed(1)} words, target ${target}). Vary sentence length — alternate short (8-12 word) and long (25-40 word) sentences within each paragraph.`;
        }
        return `Sentences are too long on average (${observed.toFixed(1)} words, target ${target}). Break long sentences into shorter ones and vary length across the paragraph.`;
      }
      case 'average_paragraph_length': {
        if (observed < range.targetMin) {
          return `Paragraphs are too short on average (${observed.toFixed(1)} words, target ${target}). Combine short paragraphs or expand them so each carries a complete thought.`;
        }
        return `Paragraphs are too long on average (${observed.toFixed(1)} words, target ${target}). Split wall-of-text paragraphs at natural topic shifts.`;
      }
      case 'em_dash_density':
        return (
          `Em-dash density is ${observed.toFixed(1)} per 200 words (hard cap ${range.targetMax} per 200 words). ` +
          'Em-dashes clustering as appositive-set-off punctuation read as AI cadence. Rewrite the flagged sentences ' +
          'using commas, a period split, or "and" instead of em-dashes.'
        );
      default: {
        // Exhaustive check: if a new metric is added to CADENCE_PASS_BAR_METRICS
        // without extending this switch, the compile-time `never` assignment
        // fails. Sentinel review [NIT]: the previous default returned an
        // un-actionable message which would silently degrade rewrite-loop
        // feedback. Now any future metric MUST add a switch case here.
        const _exhaustive: never = metricName;
        throw new Error(
          `buildPassBarReason: no case for cadence metric "${String(_exhaustive)}" — ` +
          `add a switch case before extending CADENCE_PASS_BAR_METRICS.`,
        );
      }
    }
  }

  /**
   * Runs the hard cadence pass-bar against the 4 mechanical metrics that
   * define AI voice cadence (paragraph-length variance, sentence-length
   * average, paragraph-length average, em-dash density). Returns a
   * PassBarResult with a boolean summary and a list of failures.
   *
   * The function is PURE — it takes the metrics array produced by
   * computeMechanicalMetrics and returns a verdict without touching any
   * external state. LocalEqScoringAdapter calls this BEFORE finalizing
   * the ArticleScore so a failed pass-bar can clamp overallScore to 0.
   */
  export function computePassBar(metrics: readonly MetricResult[], cadence?: CadenceTargets | null): PassBarResult {
    const failures: PassBarFailure[] = [];
    const missingMetrics: string[] = [];
    for (const metricName of CADENCE_PASS_BAR_METRICS) {
      const m = metrics.find((x) => x.name === metricName);
      // Sentinel review CRITICAL #2: previously we silently skipped
      // missing metrics, which meant a refactor that dropped one of the
      // three pass-bar rules (e.g. moving paragraph_balance_cv out of the
      // mechanical set) would silently disable that hard gate with no
      // signal. Now we surface the missing metric in the result so the
      // dashboard warns the operator and any caller can assert on it.
      // We log a warning too, since silent failures are the original
      // bug we're fixing.
      if (!m) {
        missingMetrics.push(metricName);
        // Sentinel review WARN: a missing required metric is itself a
        // FAILURE, not just a warning. The previous behavior surfaced
        // missingMetrics but kept pass=true, which let consumers
        // (rewrite loop, threshold gate) that key off pass treat a
        // disabled gate as a passing one. Now we emit a synthetic
        // PassBarFailure so any consumer that just checks pass:false
        // or failures.length > 0 also catches it.
        //
        // We still surface missingMetrics separately so the dashboard
        // can label this as 'gate disabled' rather than 'rule violated'.
        failures.push({
          metric: metricName,
          reason: `[computePassBar] required cadence metric "${metricName}" missing from input — gate disabled. Investigate and restore the metric.`,
          observedValue: 0,
        });
        // eslint-disable-next-line no-console
        console.warn(
          `[computePassBar] required cadence metric "${metricName}" missing from input — gate FAILING for this rule. ` +
          `This indicates a refactor that moved the metric out of the mechanical set, or a code path that calls computePassBar with partial metrics. ` +
          `Investigate and restore the metric.`,
        );
        continue;
      }
      const range = rangeFor(metricName, cadence);
      if (!range) continue;
      if (m.rawValue < range.targetMin || m.rawValue > range.targetMax) {
        failures.push({
          metric: metricName,
          reason: buildPassBarReason(metricName, m.rawValue, range),
          observedValue: m.rawValue,
        });
      }
    }
    return { pass: failures.length === 0, failures, missingMetrics };
  }

/**
 * Gunning-Fog-style complex-word ratio, since no domain jargon
 * wordlist exists: a word counts as "complex" if it has 3+ syllables,
 * isn't a likely proper noun (capitalized and not sentence-initial —
 * a cheap, honest proxy; no NER available), and isn't a bare number.
 * Acronym density is added on top (boosted 0.5x since it's naturally
 * much smaller in magnitude) since acronyms are a distinct jargon
 * signal syllable-counting alone misses entirely.
 */
function computeJargonDensity(sentences: string[], originalText: string, wordCount: number): number {
  if (wordCount === 0) return 0;
  let complexCount = 0;
  for (const sentence of sentences) {
    const words = wordsPreserveCase(sentence);
    words.forEach((word, i) => {
      if (/^\d+$/.test(word)) return;
      const isLikelyProperNoun = i > 0 && /^[A-Z]/.test(word);
      if (isLikelyProperNoun) return;
      if (countSyllables(word) >= 3) complexCount++;
    });
  }
  const complexWordRatio = complexCount / wordCount;
  const acronymCount = countMatches(originalText, /\b[A-Z]{2,6}\b/g);
  const acronymDensity = acronymCount / wordCount;
  return complexWordRatio + 0.5 * acronymDensity;
}

/**
 * Measures the lead paragraph's SHAPE (length-appropriateness +
 * specificity marker + no generic-opener phrase) — not whether it's
 * semantically a good lead; that nuance lives in headline_body_alignment.
 */
function computeLeadPresence(firstParagraph: string): number {
  if (!firstParagraph) return 0;
  const wordCount = tokenize(firstParagraph).length;
  const lengthScore = scoreTargetRange(wordCount, RANGES.lead_length);

  // .match(), not .test() — NUMBER_RE has the global flag and is a
  // module-level shared constant; .test()/.exec() would mutate its
  // lastIndex across calls, while .match() always searches from the
  // start regardless (same reasoning as countMatches() above).
  const hasNumber = countMatches(firstParagraph, NUMBER_RE) > 0;
  const hasProperNounSpan = /\b[A-Z][a-z]+\s+[A-Z][a-z]+\b/.test(firstParagraph);
  const hasQuote = /["“”]/.test(firstParagraph);
  const specificityScore = hasNumber || hasProperNounSpan || hasQuote ? 100 : 0;

  // Normalize curly quotes BEFORE lowercasing: models emit U+2019 etc.,
  // and the phrase list is straight-ASCII — without this the opener check
  // silently misses curly-apostrophe variants of the banned phrases.
  const firstWords = normalizeForCadenceMatching(firstParagraph).trim().slice(0, 80).toLowerCase();
  // CRITICAL: use HARD_OPENER_PHRASES (the original 8 universal-filler
  // phrases) here, NOT the full BANNED_PHRASES list. The 30 archetype-
  // specific phrases — "experts say", "the spokesperson said", "declined to
  // comment", "palace insiders", "a pattern emerges" — have legitimate
  // reporting use ("The spokesperson said Tuesday the deal fell through.")
  // and would produce false positives if used as a hard-zero opener check.
  // They are still banned at the prompt level (see drafting-prompts.ts's
  // VOICE section) and at the body level (smoke-test findBannedPhraseHits),
  // just not here on the opener specifically. See HARD_OPENER_PHRASES's
  // doc comment for the full rationale.
  const hasGenericOpener = HARD_OPENER_PHRASES.some((phrase) =>
    firstWords.includes(normalizeForCadenceMatching(phrase).toLowerCase()),
  );
  const openerScore = hasGenericOpener ? 0 : 100;

  return 0.4 * lengthScore + 0.4 * specificityScore + 0.2 * openerScore;
}

/** Raw coefficient-of-variation of paragraph lengths (no scoring, no clipping). Exposed separately so computePassBar can gate on the actual CV value (target [0.3, 0.7]) rather than the 0-100 normalized paragraph-balance score. Returns 0 for fewer than 2 paragraphs (cv is undefined for a single sample). */
function computeParagraphBalanceCv(paragraphs: string[]): number {
  if (paragraphs.length < 2) return 0;
  const lengths = paragraphs.map((p) => tokenize(p).length);
  const m = mean(lengths);
  return m > 0 ? stddev(lengths) / m : 0;
}

/** Coefficient-of-variation of paragraph lengths, minus a "wall of text" outlier penalty — too-uniform reads as templated, too-varied reads as sloppy, either way a single giant paragraph is its own separate problem. */
function computeParagraphBalance(paragraphs: string[]): number {
  if (paragraphs.length < 2) return paragraphs.length === 1 ? 50 : 0;
  const cv = computeParagraphBalanceCv(paragraphs);
  const cvScore = scoreTargetRange(cv, RANGES.paragraph_balance_cv);
  const outlierFraction = paragraphs.map((p) => tokenize(p).length).filter((len) => len > 150).length / paragraphs.length;
  return Math.max(0, Math.min(100, cvScore - 60 * outlierFraction));
}

/** Only counts a quotation mark as an "attributed" quote if a reporting verb (ATTRIBUTION_RE) appears in the same or an adjacent sentence — reduces false positives from scare quotes / quoted terms. Normalized per 500 words so longer articles aren't penalized for not fitting proportionally more quotes. */
function computeAttributedQuoteDensity(plainBody: string, wordCount: number): number {
  const sentences = splitSentencesGuarded(plainBody);
  let attributedCount = 0;
  for (let i = 0; i < sentences.length; i++) {
    if (!/["“”]/.test(sentences[i])) continue;
    const window = [sentences[i - 1], sentences[i], sentences[i + 1]].filter(Boolean).join(' ');
    if (countMatches(window, ATTRIBUTION_RE) > 0) attributedCount++;
  }
  const per500Words = wordCount > 0 ? attributedCount / (wordCount / 500) : 0;
  return per500Words;
}

/** SERP/technical shape (character/tag counts) — a different lens from title_quality_score/excerpt_quality_score's narrative-quality judgment, despite touching the same fields. */
function computeMetadataCompleteness(article: ScorableArticle): number {
  const descScore = scoreTargetRange(article.metadata.metaDescription.length, RANGES.metadata_description_length);
  const tagScore = scoreTargetRange(article.metadata.tags.length, RANGES.metadata_tag_count);
  const titleScore = scoreTargetRange(article.title.length, RANGES.metadata_title_length);
  const excerptScore = scoreTargetRange(article.excerpt.length, RANGES.metadata_excerpt_length);
  return 0.35 * descScore + 0.25 * tagScore + 0.2 * titleScore + 0.2 * excerptScore;
}


/**
 * Batch B4 (external_link_count): the scoring input carries the publication
 * as a free-form site string ("example.com", possibly "https://www.example.com/path" or
 * "sc-domain:example.com" — the CLI accepts all three). Reduce it to a bare host
 * for same-site comparison; returns null when nothing usable is there.
 */
function normalizeSiteHost(site: string | undefined): string | null {
  if (!site) return null;
  const withoutScheme = site.replace(/^https?:\/\//i, '');
  const host = withoutScheme.split('/')[0].split(':')[0].toLowerCase().replace(/^www\./, '');
  return host || null;
}

/**
 * Counts absolute http(s) links in the body that point OUTSIDE the blog's
 * own host. Markdown links and bare URLs are extracted by
 * evidence-grounding.ts's extractCitedUrls (image links excluded). A link to
 * the blog's own host (or a subdomain of it) is internal navigation, not
 * evidence, and does not count. When no site context is available the
 * internal/external distinction is impossible, so every absolute link counts
 * as external — documented, and the generous side of the ambiguity for a
 * "link out at least N times" target.
 */
export function countExternalLinks(body: string, site?: string): number {
  const urls = extractCitedUrls(body);
  const ownHost = normalizeSiteHost(site);
  if (!ownHost) return urls.length;
  return urls.filter((raw) => {
    let host: string;
    try {
      host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return true; // unparseable absolute URL: count it rather than hide it
    }
    return host !== ownHost && !host.endsWith(`.${ownHost}`);
  }).length;
}

/**
 * Batch B4 (em_dash_density feedback): the sentences that actually carry
 * em-dashes, for the revise prompt to quote. Up to
 * MAX_EM_DASH_FEEDBACK_SENTENCES, in body order.
 */
export function findEmDashOffenderSentences(
  body: string,
  max: number = MAX_EM_DASH_FEEDBACK_SENTENCES,
): string[] {
  const plain = stripMarkdown(body);
  return splitSentencesGuarded(plain)
    .filter((s) => s.includes('—'))
    .slice(0, max)
    .map((s) => s.trim());
}
