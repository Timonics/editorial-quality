/**
 * Mechanism A, step 5: deterministic SEO coverage metrics.
 *
 * When (and ONLY when) the scoring input carries an SeoScoringContext
 * (a target query + the measured SERP landscape built pre-draft), the
 * finished draft is scored mechanically against BOTH:
 *
 *   - the query itself — is it in the title, the lead, the section
 *     headings, at a sane density (under-use AND stuffing both score
 *     down)?, and
 *   - the live SERP evidence — what fraction of the subtopics the ranking
 *     pages actually cover does this draft cover? (`serp_subtopic_coverage`
 *     is the headline "evidence vs live SERP" metric.)
 *
 * Returns [] when the context is null — exactly how external_link_count
 * treats a missing `site`: jobs without a target query (existing GraphQL
 * callers, the eq-ce CLI, site-threshold calibration scoring real
 * published articles) are completely untouched, and the SEO category
 * keeps its single legacy metric (metadata_completeness_score).
 *
 * Deliberately NOT cadence pass-bar members (Mechanism A design
 * decision): coverage failures are content-completeness signals, not AI
 * voice tells — they ride the quality rewrite budget via the seoShort
 * loop condition in DraftArticleUseCase instead, the linksShort precedent.
 *
 * All constants are provisional/adjustable, documented like every other
 * RANGES entry in mechanical-metrics.ts.
 */

import { tokenize } from '../../eq-ce/style-vector';
import { normalizeHeadingText, type SerpLandscape } from '../../seo/domain/serp-landscape';
import type { MetricResult, ScorableArticle, SeoScoringContext } from './ports/scoring.port';
import { scoreTargetRange, type TargetRange } from './target-range';
import { stripMarkdown } from './strip-markdown';

/**
 * Floor on serp_subtopic_coverage's normalized score below which the
 * revise loop keeps rewriting (rides the quality budget — the linksShort
 * precedent). 60 means "at least ~3 of every 5 consensus subtopics
 * covered". Provisional: chosen as a reasonable completeness bar before
 * real target-query drafts exist to calibrate against; expect to move it
 * with data.
 */
export const SEO_COVERAGE_FLOOR = 60;

/** Size of the opening window the query must appear in (query_in_lead), in words. */
export const QUERY_LEAD_WORD_COUNT = 100;

/**
 * query_density band, in exact-query-phrase occurrences per 100 words.
 * targetMin 0.3 ≈ one occurrence per ~300 words (a draft that never states
 * its query reads off-target); targetMax 1.5 ≈ one per ~65 words;
 * hardCeiling 3 is the stuffing cliff — past one occurrence per ~33 words
 * the score ramps to 0 (mechanical keyword repetition, exactly what the
 * prompt's anti-stuffing sentence forbids). raw = 0 maps to score 0 on
 * purpose (under-use is a real miss), which is why hardFloor stays 0
 * unlike em_dash_density's -1 trick.
 */
const SEO_RANGES: Record<string, TargetRange> = {
  query_density: { hardFloor: 0, targetMin: 0.3, targetMax: 1.5, hardCeiling: 3 },
};

/**
 * Terms dropped from the query before content-term matching (articles,
 * prepositions, auxiliaries — words that appear in every heading and
 * carry no topical signal). Deliberately small: over-pruning turns
 * "what is the esu program" into "esu program" AND loses real terms.
 * "vs"/"versus" stay IN — they're load-bearing in comparison queries.
 */
const QUERY_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'by', 'for', 'from', 'has', 'have', 'how', 'in', 'is',
  'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'where', 'which', 'who', 'why',
  'will', 'with',
]);

function metric(name: string, rawValue: number, normalizedScore: number): MetricResult {
  return { name, category: 'SEO', rawValue, normalizedScore };
}

/** The query's content terms: tokenized, lowercased, stopwords removed, deduped. */
export function queryContentTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of tokenize(stripMarkdown(query))) {
    const w = word.toLowerCase();
    // Single LETTERS are dropped ("a" is stopworded anyway); single DIGITS
    // are kept — model numbers are exactly the single characters that carry
    // meaning in this pipeline's tech queries ("Pixel 9", "iPhone 8", "One
    // UI 9" all collapse to the wrong product without the digit).
    if ((w.length < 2 && !/^\d+$/.test(w)) || QUERY_STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    terms.push(w);
  }
  return terms;
}

/**
 * Word-boundary containment on lowercase text: the term's words must
 * appear contiguously (single spaces between them) surrounded by
 * non-word characters or string edges. Conservative on purpose — a
 * subtopic phrase split by punctuation ("Windows 10's ESU") does not
 * count as covered; a false "uncovered" costs one rewrite-loop prompt
 * line, a false "covered" would let a real gap ship.
 */
export function containsTerm(lowerText: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[^a-z0-9]+');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(lowerText);
}

/**
 * The draft's own section headings: markdown H2/H3 lines, normalized the
 * same way as the SERP headings (normalizeHeadingText) so the two are
 * directly comparable. Used by query_heading_coverage and by the rewrite
 * feedback's named-missing-subtopics list.
 */
export function extractDraftHeadings(body: string): string[] {
  const headings: string[] = [];
  const re = /^#{2,3}\s+(.+?)\s*#*\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const normalized = normalizeHeadingText(match[1]);
    if (normalized) headings.push(normalized);
  }
  return headings;
}

/** Builds the exact-phrase regex source for the query (content terms joined by non-word runs). */
function phrasePattern(terms: readonly string[]): string | null {
  if (terms.length === 0) return null;
  return terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^a-z0-9]+');
}

/** Counts non-overlapping occurrences of the query phrase in already-lowercased plain text. */
function countPhraseOccurrences(lowerText: string, terms: readonly string[]): number {
  const pattern = phrasePattern(terms);
  if (!pattern) return 0;
  return (lowerText.match(new RegExp(`(?:^|[^a-z0-9])${pattern}(?=$|[^a-z0-9])`, 'g')) ?? []).length;
}

/**
 * SERP subtopics the draft does NOT cover — the named list the rewrite
 * feedback quotes. Coverage check is the same one serp_subtopic_coverage
 * uses: the subtopic phrase must appear in a draft heading or the body.
 */
export function findMissingSubtopics(body: string, subtopics: readonly string[]): string[] {
  if (subtopics.length === 0) return [];
  const lowerBody = stripMarkdown(body).toLowerCase();
  const headings = extractDraftHeadings(body).join(' ');
  return subtopics.filter((s) => !containsTerm(headings, s) && !containsTerm(lowerBody, s));
}

/**
 * True when `digit` appears within a few words of `word` in either order.
 * Gap is a character budget (~40 chars ≈ up to 5 small words) rather than a
 * word-regex so punctuation between them doesn't matter.
 */
function digitNearTerm(body: string, digit: string, word: string): boolean {
  const gap = '[^a-z0-9]{0,40}';
  const re = new RegExp(`\\b${word}\\b${gap}\\b${digit}\\b|\\b${digit}\\b${gap}\\b${word}\\b`);
  return re.test(body);
}

/**
 * Splits the secondary keyword list into covered / missing for one draft
 * (Mechanism A2). A secondary counts as covered when ALL its content
 * terms appear somewhere in the body — deliberately looser than the
 * primary's exact-phrase checks (title/lead/density stay primary-only;
 * secondaries are "worked in where they genuinely fit", so the check
 * asks presence, not placement). The missing list feeds the rewrite
 * feedback so gaps are named, not implied.
 *
 * Sentinel review: a term that is PURE DIGITS ('15', '11') must appear
 * within a few words of one of the query's alphabetic terms — otherwise
 * a bare numeral in unrelated prose ("only 15 minutes", "Chapter 11")
 * would count 'iphone 15' / 'windows 11' as covered and the rewrite loop
 * would skip a real gap.
 */
export function partitionSecondaryKeywords(
  body: string,
  secondaryQueries: readonly string[],
): { covered: string[]; missing: string[] } {
  const lowerBody = stripMarkdown(body).toLowerCase();
  const covered: string[] = [];
  const missing: string[] = [];
  for (const q of secondaryQueries) {
    const terms = queryContentTerms(q);
    if (terms.length === 0) {
      missing.push(q);
      continue;
    }
    const alphaTerms = terms.filter((t) => /[a-z]/.test(t));
    const allPresent = terms.every((t) =>
      /^\d+$/.test(t)
        ? alphaTerms.length > 0 && alphaTerms.some((a) => digitNearTerm(lowerBody, t, a))
        : containsTerm(lowerBody, t),
    );
    if (allPresent) covered.push(q);
    else missing.push(q);
  }
  return { covered, missing };
}

/**
 * Computes the 4-5 SEO coverage metrics for a scored draft. `seo ===
 * null` → [] (no target query: scoring is exactly as before this
 * mechanism existed). `seo.serpLandscape === null` (search/fetch failed
 * pre-draft) → the query metrics still compute, serp_subtopic_coverage
 * is omitted (there is no evidence to score coverage against — same
 * honesty rule as external_link_count's null-scoring-input case).
 */
export function computeSeoMetrics(article: ScorableArticle, seo: SeoScoringContext | null): MetricResult[] {
  if (!seo) return [];

  const plainBody = stripMarkdown(article.body);
  const lowerBody = plainBody.toLowerCase();
  const words = tokenize(plainBody);
  const terms = queryContentTerms(seo.targetQuery);
  const secondaries = seo.secondaryQueries ?? [];
  // Heading coverage generalizes to ALL keywords' content terms when
  // secondaries exist (a secondary that never reaches a section heading
  // is long-tail stuffing in prose, not coverage). Single-keyword jobs:
  // union === primary terms, identical to pre-A2 behavior.
  const headingTerms = [...new Set([...terms, ...secondaries.flatMap((q) => queryContentTerms(q))])];
  const phrase = phrasePattern(terms);
  const lowerTitle = article.title.toLowerCase();

  const metrics: MetricResult[] = [];

  // query_in_title (0/100): exact phrase OR all content terms present
  // order-free (the "natural variant" the prompt allows: "Windows 10's
  // ESU signup" satisfies "windows 10 esu"). The exact arm goes through
  // the shared countPhraseOccurrences helper (sentinel review WARN
  // 2026-10-30): punctuation BETWEEN terms ("Windows 10: ESU") is
  // tolerated by its '[^a-z0-9]+' join; only an inserted WORD ("Windows
  // 10: the ESU signup") falls to the variant arm — which is the intended
  // division, and both arms score identically (binary 0/100).
  const inTitleExact = phrase !== null && countPhraseOccurrences(lowerTitle, terms) > 0;
  const inTitleVariant = terms.length > 0 && terms.every((t) => containsTerm(lowerTitle, t));
  const inTitle = inTitleExact || inTitleVariant;
  metrics.push(metric('query_in_title', inTitle ? 1 : 0, inTitle ? 100 : 0));

  // query_in_lead (0/100): the exact phrase inside the opening
  // QUERY_LEAD_WORD_COUNT words. Stricter than the title check — the
  // lead should state the subject plainly, not just allude to it. Same
  // shared phrase-matching helper as the title's exact arm.
  const lead = words.slice(0, QUERY_LEAD_WORD_COUNT).join(' ').toLowerCase();
  const inLead = phrase !== null && countPhraseOccurrences(lead, terms) > 0;
  metrics.push(metric('query_in_lead', inLead ? 1 : 0, inLead ? 100 : 0));

  // query_heading_coverage (0-100): fraction of keyword content terms
  // (primary + secondaries when present) appearing in draft H2/H3s —
  // "the keywords show up in section headings, not just the prose".
  const headings = extractDraftHeadings(article.body);
  const headingText = headings.join(' ');
  const headingCoverage =
    headingTerms.length === 0 ? 0 : headingTerms.filter((t) => containsTerm(headingText, t)).length / headingTerms.length;
  metrics.push(metric('query_heading_coverage', headingCoverage, Math.round(headingCoverage * 100)));

  // query_density: phrase occurrences per 100 words against the band —
  // under-use and stuffing both score down.
  const occurrences = countPhraseOccurrences(lowerBody, terms);
  const density = words.length > 0 ? (occurrences / words.length) * 100 : 0;
  metrics.push(metric('query_density', density, scoreTargetRange(density, SEO_RANGES.query_density)));

  // serp_subtopic_coverage (0-100): fraction of measured SERP subtopics
  // whose phrase appears in a draft heading or the body — the headline
  // evidence-vs-live-SERP metric. Omitted (not zeroed) when there is no
  // landscape: "no evidence" and "covered nothing" must stay
  // distinguishable, so the revise-loop condition stays inert instead of
  // looping on a fabricated 0.
  const landscape: SerpLandscape | null = seo.serpLandscape;
  if (landscape && landscape.subtopics.length > 0) {
    const covered = landscape.subtopics.length - findMissingSubtopics(article.body, landscape.subtopics).length;
    const coverage = covered / landscape.subtopics.length;
    metrics.push(metric('serp_subtopic_coverage', coverage, Math.round(coverage * 100)));
  }

  // secondary_keyword_coverage (0-100, Mechanism A2): fraction of the
  // secondary keyword list whose content terms all appear in the body.
  // Omitted (not zeroed) when the job carries no secondaries — same
  // honesty rule as the landscape metric; a single-keyword job must not
  // gain or lose an SEO metric it never asked for.
  if (secondaries.length > 0) {
    const { covered } = partitionSecondaryKeywords(article.body, secondaries);
    const secondaryCoverage = covered.length / secondaries.length;
    metrics.push(metric('secondary_keyword_coverage', secondaryCoverage, Math.round(secondaryCoverage * 100)));
  }

  return metrics;
}
