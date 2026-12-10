/**
 * Verbatim-overlap (plagiarism) checking between a draft and the search
 * evidence the model was actually shown during its tool loop.
 *
 * Scope — read this before extending:
 *   - What this CAN guarantee: no passage of >= VERBATIM_SPAN_MIN_WORDS
 *     contiguous words in the draft is a verbatim copy of any source
 *     snippet the model was shown (the `searchEvidence` both LLM
 *     adapters return). Since the research protocol requires every
 *     disputable claim to come from those results, this is the copy
 *     surface that matters.
 *   - What this CANNOT do: detect copying from sources the model was
 *     never shown (would require fetching and fingerprinting the whole
 *     web), and it says nothing about third-party "AI detectors" —
 *     those are unreliable statistical guesses no pipeline can
 *     guarantee against. The defence there is the existing per-writer
 *     variance/cadence machinery plus the prompt layer; this module is
 *     the deterministic half of the plagiarism story.
 *   - One snippet per URL: the evidence model keeps only the FIRST
 *     content snippet per source URL (both LLM adapters key a Map by
 *     URL and ignore later snippets for the same page). So the checked
 *     copy surface is the first snippet of each source the model was
 *     shown — later portions of a long page are not in the evidence
 *     set and cannot be matched against. Accepted limitation; closing
 *     it would need an evidence shape change in llm.port.
 *
 * Deterministic by design: a word-shingle (n-gram) exact match after
 * normalization (lowercase, alphanumeric tokens). No LLM call, no
 * heuristics — the same input always produces the same verdict, so it
 * can gate the rewrite loop.
 *
 * Quoted-attribution exemption: a verbatim run that sits entirely inside
 * quotation marks in the draft (and is at most QUOTED_SPAN_MAX_WORDS
 * long) is intentional quoting — official statements, store listings,
 * product names — and is not reported. Anything unquoted, or any quote
 * longer than the cap, is still flagged.
 */
import { stripEmDashesForPrompt } from './drafting-prompts';

/**
 * A contiguous run of draft words found verbatim in a source. `wordCount`
 * is the maximal run length after merging overlapping windows.
 */
export interface VerbatimSpan {
  /** The flagged passage as it appears in the draft. */
  readonly text: string;
  readonly sourceUrl: string;
  readonly wordCount: number;
}

export interface PlagiarismVerdict {
  /** True when no span reached VERBATIM_SPAN_MIN_WORDS. */
  readonly passed: boolean;
  readonly spans: VerbatimSpan[];
  /** Longest flagged span, in words (0 when passed). */
  readonly maxSpanWords: number;
}

/**
 * Minimum contiguous-word overlap that counts as copied. 8 words is the
 * conventional plagiarism-detection shingle size: shorter matches are
 * almost always stock phrases ("according to the bureau of labor
 * statistics") that no honest writer can avoid.
 */
export const VERBATIM_SPAN_MIN_WORDS = 8;

/**
 * A verbatim run inside a quoted, attributed passage is legitimate
 * reporting (an official statement, a store listing, a tweet), not
 * plagiarism — the sentinel review flagged the blanket ban as forcing
 * paraphrase of wording that should stay precise (product names, official
 * statements). Quotes longer than this are not "short quoted text" anymore
 * and are flagged regardless of quotation marks, so quoting cannot become
 * a loophole for copying a whole paragraph.
 */
export const QUOTED_SPAN_MAX_WORDS = 30;

/**
 * Upper bound on the evidence content scanned per source. Search
 * snippets are a few hundred characters, but a defensive cap keeps a
 * pathological adapter response from turning the scan quadratic.
 */
const MAX_EVIDENCE_WORDS_PER_SOURCE = 2_000;

/** Lowercase alphanumeric word tokens — punctuation-insensitive matching. */
function normalizeWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}

/**
 * Word tokens WITH character offsets into the original text, so a flagged
 * span can be located in the raw draft (needed to test whether the span
 * sits inside a quoted, attributed passage).
 */
function normalizeWordsWithOffsets(text: string): Array<{ word: string; start: number; end: number }> {
  const out: Array<{ word: string; start: number; end: number }> = [];
  for (const m of text.toLowerCase().matchAll(/[a-z0-9']+/g)) {
    out.push({ word: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  return out;
}

/**
 * Character ranges of quoted passages (straight "..." and curly "…"
 * double quotes, single-line). A verbatim span fully inside one of these
 * ranges is treated as intentional quoted attribution, not copied prose.
 */
function quotedRegions(text: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];
  for (const m of text.matchAll(/"[^"\n]+"|“[^”\n]+”/g)) {
    regions.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  return regions;
}

/**
 * All N-word shingles of a word list, mapped to every source position they
 * start at (comma-joined key -> ascending start indices). Position-aware —
 * not a bare Set — so span extension can require the next window to match
 * at the NEXT source index, not merely somewhere in the source (a plain
 * membership check can stitch non-contiguous source fragments into one
 * reported "verbatim" span when two source positions happen to match
 * adjacent draft windows).
 */
function shinglePositions(words: string[], n: number): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (let i = 0; i + n <= words.length; i++) {
    const key = words.slice(i, i + n).join(' ');
    const positions = map.get(key);
    if (positions) positions.push(i);
    else map.set(key, [i]);
  }
  return map;
}

/**
 * Finds every maximal verbatim span of the draft that matches a source.
 * Algorithm: scan the draft word sequence with a sliding N-word window;
 * when a window matches a source shingle, extend greedily in both
 * directions against that source's word list — but only while each next
 * window matches at the NEXT source index, so a reported span is always
 * contiguous in one source run (never a splice of fragments from
 * different source positions). Every source competes per window and the
 * globally longest contiguous span wins (attributed to its own source);
 * further reports whose start falls inside an already-reported span are
 * suppressed.
 */
export function findVerbatimSpans(
  draftBody: string,
  evidence: ReadonlyArray<{ url: string; content: string }>,
): VerbatimSpan[] {
  const draftWords = normalizeWords(draftBody);
  const draftTokens = normalizeWordsWithOffsets(draftBody);
  const quotes = quotedRegions(draftBody);
  const n = VERBATIM_SPAN_MIN_WORDS;
  if (draftWords.length < n) return [];

  interface SourceIndex {
    url: string;
    words: string[];
    shingles: Map<string, number[]>;
  }
  const sources: SourceIndex[] = [];
  for (const e of evidence) {
    const words = normalizeWords(e.content).slice(0, MAX_EVIDENCE_WORDS_PER_SOURCE);
    if (words.length >= n) {
      sources.push({ url: e.url, words, shingles: shinglePositions(words, n) });
    }
  }
  if (sources.length === 0) return [];

  const spans: VerbatimSpan[] = [];
  let coveredUntil = -1; // draft-word index covered by the previous span

  for (let i = 0; i + n <= draftWords.length; i++) {
    if (i <= coveredUntil) continue;
    const windowKey = draftWords.slice(i, i + n).join(' ');

    // Contenders from EVERY source for this window, not just the first
    // source that yields a span: sources overlap (aggregated search results
    // repeat URLs), and a later source may have the longer genuine run for
    // the same draft words. The globally longest contiguous span wins and
    // is attributed to its own source.
    let best: { src: SourceIndex; start: number; end: number } | null = null;
    for (const src of sources) {
      const seedPositions = src.shingles.get(windowKey);
      if (!seedPositions) continue;

      // Extension must be contiguous IN THE SOURCE: a seed window anchored
      // at source position `anchor` can only extend right while each next
      // N-word window matches at anchor+1, anchor+2, ... (and left
      // symmetrically). The same shingle can occur at several source
      // positions — try each anchor and keep the longest span, so a
      // repeated passage still reports its genuinely longest contiguous run.
      for (const anchor of seedPositions) {
        // Extend right: keep consuming draft words while the source
        // contains the extended N-word window at the next source index.
        let end = i + n; // exclusive
        while (
          end < draftWords.length &&
          (src.shingles.get(draftWords.slice(end - n + 1, end + 1).join(' '))?.includes(anchor + end - n + 1 - i) ?? false)
        ) {
          end++;
        }
        // Extend left symmetrically (window start moving back), but never
        // back into a region a previous span already reported.
        let start = i;
        while (
          start > 0 &&
          start - 1 > coveredUntil &&
          (src.shingles.get(draftWords.slice(start - 1, start - 1 + n).join(' '))?.includes(anchor + start - 1 - i) ?? false)
        ) {
          start--;
        }
        if (!best || end - start > best.end - best.start) {
          best = { src, start, end };
        }
      }
    }
    if (!best) continue;
    const { src, start, end } = best;

    // Quoted-attribution exemption: a verbatim run fully inside quotation
    // marks is legitimate reporting (official statement, store listing),
    // provided it stays within QUOTED_SPAN_MAX_WORDS. Skip it — but leave
    // `coveredUntil` untouched so overlapping unquoted copies are still
    // caught by later windows.
    if (end - start <= QUOTED_SPAN_MAX_WORDS) {
      const spanStart = draftTokens[start].start;
      const spanEnd = draftTokens[end - 1].end;
      if (quotes.some(([qStart, qEnd]) => qStart <= spanStart && spanEnd <= qEnd)) continue;
    }

    const text = draftWords.slice(start, end).join(' ');
    spans.push({ text, sourceUrl: src.url, wordCount: end - start });
    coveredUntil = end - 1;
    i = end - n; // resume scanning just after this span
  }

  // De-duplicate: the same passage can appear in several sources
  // (aggregated search results repeat URLs). Keep the first report.
  const seen = new Set<string>();
  return spans.filter((s) => {
    if (seen.has(s.text)) return false;
    seen.add(s.text);
    return true;
  });
}

/**
 * Verdict for the rewrite loop. `passed` is false when ANY span of
 * >= VERBATIM_SPAN_MIN_WORDS was found — one verbatim sentence from a
 * source is one too many for shipped editorial copy, regardless of how
 * short the rest of the overlap is.
 */
export function checkPlagiarism(
  draftBody: string,
  evidence: ReadonlyArray<{ url: string; content: string }>,
): PlagiarismVerdict {
  const spans = findVerbatimSpans(draftBody, evidence);
  return {
    passed: spans.length === 0,
    spans,
    maxSpanWords: spans.reduce((max, s) => Math.max(max, s.wordCount), 0),
  };
}

/**
 * Targeted, model-facing feedback for the rewrite loop. Named plainly so
 * the model understands this is a mechanical (not stylistic) failure:
 * the flagged passages were found verbatim in its own research results.
 */
export function buildPlagiarismFeedback(spans: readonly VerbatimSpan[]): string {
  const lines = [
    'PLAGIARISM (mechanical check, failed): one or more passages copy text verbatim from the search results you were given.',
    'Rewrite every flagged passage in your own words: same facts, fresh wording AND fresh sentence structure. Do not swap synonyms one-for-one; restructure.',
  ];
  for (const s of spans.slice(0, 5)) {
    // Quoted spans pass through stripEmDashesForPrompt: no em-dashes in
    // model-facing feedback (house rule, batch B4), even when the copied
    // passage itself contains them.
    const text = stripEmDashesForPrompt(s.text);
    lines.push(`- ${s.wordCount}-word span matching ${s.sourceUrl}: "${text.slice(0, 120)}${text.length > 120 ? '…' : ''}"`);
  }
  if (spans.length > 5) {
    lines.push(`- …and ${spans.length - 5} more flagged span(s).`);
  }
  return lines.join('\n');
}
