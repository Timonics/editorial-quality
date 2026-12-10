/**
 * Structural AI-tell detection — the layer BELOW phrases.
 *
 * The 2026-10 external review of the drafting pipeline found the
 * banned-phrase approach is whack-a-mole: the model migrates to a fresh
 * surface form ("worth noting", "the wrinkle", "here's the thing") the
 * week after its variant lands on the list. The durable signal is the
 * STRUCTURE those phrases instantiate:
 *
 *   - Rhetorical-pivot paragraph openers — paragraphs that open with an
 *     evaluative adverb ("Notably,", "Importantly,", "Of course,") exist
 *     to tell the reader what to think, not to inform. One is fine; at
 *     LLM density (3+ per article) it is a template skeleton.
 *   - Closer formulas — the final paragraph opening with "Ultimately," /
 *     "At the end of the day," / "The bottom line is" is the tidy-closer
 *     tell the review flagged in every GTA draft.
 *   - Boilerplate section headers — generic H2/H3s ("Who it's for:",
 *     "The takeaway", "Wrapping up") that carry no information.
 *   - Repeated paragraph prefixes — the same opening words starting 3+
 *     paragraphs ("Who it's for: ..." repeated per section) — the
 *     template skeleton itself, regardless of which words fill it.
 *
 * Deterministic, no LLM call, report-only — same channel as
 * repetition-check.ts (which covers what this file deliberately does
 * NOT: in-sentence hedging shingle repeats and link stuffing).
 */

/** A paragraph opener in this set, at this density, is a template tell. */
const PIVOT_OPENER_MIN_PARAGRAPHS = 3;

/** Rhetorical-pivot adverbs — paragraph-initial, followed by comma/dash. */
const PIVOT_OPENER_RE =
  /^(?:notably|importantly|crucially|interestingly|significantly|of course|naturally|clearly|obviously|admittedly|unsurprisingly|thankfully|surely|needless to say)[,—–-]/i;

/** Closer formulas — the FINAL paragraph must not open with one of these. */
const CLOSER_FORMULA_RE =
  /^(?:ultimately|at the end of the day|all in all|in the end|when all is said and done|bottom line[,:]|the bottom line is|final thoughts?[,:]?|wrapping up[,:]?|so where does (?:this|that) leave us|the takeaway[,:]?|key takeaway[,:]?)/i;

/**
 * Boilerplate section headers — markdown H2/H3s whose entire text is a
 * generic formula. Matched against the header text with #'s and
 * trailing punctuation stripped.
 */
const BOILERPLATE_HEADER_RE =
  /^(?:who it's for|what this means for you|the (?:bottom line|takeaway|catch|wrinkle|big picture)|a practical note|in (?:conclusion|summary)|final thoughts?|wrapping up|frequently asked questions|faqs?|key takeaways?|why it matters|what to watch|the (?:short |long )?answer)\b/i;

/** Prefix length (words) for the repeated-paragraph-prefix check. */
const PREFIX_WORDS = 4;
/** The same prefix starting this many paragraphs is a template skeleton. */
const PREFIX_MIN_PARAGRAPHS = 3;
/** Max flagged items reported per category, to keep the warning readable. */
const MAX_REPORTED = 5;

export interface StructuralTellsResult {
  /** Paragraph count opening with a rhetorical-pivot adverb. */
  readonly pivotOpenerCount: number;
  /** The matched pivot openers (up to MAX_REPORTED). */
  readonly pivotOpeners: readonly string[];
  /** The final paragraph opens with a closer formula. */
  readonly closerFormula: boolean;
  /** Generic boilerplate header texts found (up to MAX_REPORTED). */
  readonly boilerplateHeaders: readonly string[];
  /** Paragraph-opening prefixes (4 words) shared by 3+ paragraphs. */
  readonly repeatedPrefixes: readonly string[];
  readonly passed: boolean;
}

interface ParagraphSlice {
  readonly text: string;
  /** Paragraph text with any leading markdown header marker stripped. */
  readonly withoutHeader: string;
  readonly headerText: string | null;
}

function sliceParagraphs(body: string): ParagraphSlice[] {
  return body
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((text) => {
      const header = text.match(/^#{1,6}\s+(.+)$/m);
      return {
        text,
        withoutHeader: header ? text.slice(text.indexOf('\n') + 1).trim() : text,
        headerText: header ? header[1].trim() : null,
      };
    });
}

function wordTokens(text: string): string[] {
  return text
    .toLowerCase()
    .match(/[a-z0-9']+/g) ?? [];
}

export function checkStructuralTells(body: string): StructuralTellsResult {
  const paragraphs = sliceParagraphs(body);

  // 1. Rhetorical-pivot openers. Skip the FIRST paragraph — a genuine
  // hook may legitimately open evaluatively; the tell is the pattern
  // repeated through the body.
  const pivotOpeners: string[] = [];
  for (const p of paragraphs.slice(1)) {
    const candidate = p.headerText ?? p.text;
    const m = candidate.match(PIVOT_OPENER_RE);
    if (m) {
      pivotOpeners.push(m[0]);
      if (pivotOpeners.length >= MAX_REPORTED) break;
    }
  }

  // 2. Closer formula on the final paragraph.
  const last = paragraphs[paragraphs.length - 1];
  const closerFormula = last ? CLOSER_FORMULA_RE.test(last.headerText ?? last.text) : false;

  // 3. Boilerplate section headers.
  const boilerplateHeaders: string[] = [];
  for (const p of paragraphs) {
    if (!p.headerText) continue;
    const stripped = p.headerText.replace(/[.:!?\s]+$/g, '');
    if (BOILERPLATE_HEADER_RE.test(stripped)) {
      boilerplateHeaders.push(p.headerText);
      if (boilerplateHeaders.length >= MAX_REPORTED) break;
    }
  }

  // 4. Repeated paragraph prefixes — the template skeleton itself.
  const prefixCounts = new Map<string, number>();
  for (const p of paragraphs) {
    const tokens = wordTokens(p.withoutHeader || p.text);
    if (tokens.length < PREFIX_WORDS) continue;
    const prefix = tokens.slice(0, PREFIX_WORDS).join(' ');
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  const repeatedPrefixes = [...prefixCounts.entries()]
    .filter(([, count]) => count >= PREFIX_MIN_PARAGRAPHS)
    .map(([prefix]) => prefix)
    .slice(0, MAX_REPORTED);

  const pivotOpenerCount = paragraphs.slice(1).filter((p) =>
    PIVOT_OPENER_RE.test(p.headerText ?? p.text),
  ).length;

  return {
    pivotOpenerCount,
    pivotOpeners,
    closerFormula,
    boilerplateHeaders,
    repeatedPrefixes,
    passed:
      pivotOpenerCount < PIVOT_OPENER_MIN_PARAGRAPHS &&
      !closerFormula &&
      boilerplateHeaders.length === 0 &&
      repeatedPrefixes.length === 0,
  };
}

/** Renders the report-only warning, or null when the structure is clean. */
export function buildStructuralTellsWarning(result: StructuralTellsResult): string | null {
  const parts: string[] = [];
  if (result.pivotOpenerCount >= PIVOT_OPENER_MIN_PARAGRAPHS) {
    const shown = result.pivotOpeners.slice(0, 3).map((p) => `"${p}"`).join('; ');
    parts.push(
      `${result.pivotOpenerCount} paragraphs open with a rhetorical-pivot adverb (template tell): ${shown}`,
    );
  }
  if (result.closerFormula) {
    parts.push('the final paragraph opens with a closer formula ("Ultimately…", "The bottom line…")');
  }
  if (result.boilerplateHeaders.length > 0) {
    const shown = result.boilerplateHeaders.slice(0, 3).map((h) => `"${h}"`).join('; ');
    parts.push(`${result.boilerplateHeaders.length} boilerplate section header(s): ${shown}`);
  }
  if (result.repeatedPrefixes.length > 0) {
    const shown = result.repeatedPrefixes.slice(0, 3).map((p) => `"${p}…"`).join('; ');
    parts.push(`${result.repeatedPrefixes.length} paragraph-opening prefix(es) repeated ${PREFIX_MIN_PARAGRAPHS}+ times: ${shown}`);
  }
  if (parts.length === 0) return null;
  return `Structural tells (deterministic, report-only): ${parts.join('; ')}.`;
}
