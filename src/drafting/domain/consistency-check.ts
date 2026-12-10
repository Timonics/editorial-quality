/**
 * Mechanical consistency between the FINAL article and its own
 * ledger/evidence (Phase 4, report-only).
 *
 * The 2026-10 external review's grounding demands, restated mechanically:
 *
 *   - "Every number, date and time in the body must exist in the ledger."
 *     Relaxed here to also accept the raw retrieved evidence: the Phase-3
 *     ledger is the approved-fact set, but derived values (a duration
 *     computed from two retrieved dates, a price converted across
 *     currencies) are produced by the deterministic tools and are legit
 *     even when no single ledger row states them verbatim — as long as
 *     the raw numbers they were derived from appear in the evidence the
 *     model was actually shown. A number in NEITHER is unmoored: nothing
 *     the pipeline retrieved says it, so it was guessed or hallucinated.
 *   - "Every quote must be a substring of a retrieved source." Quoted
 *     spans (4+ words) that appear in no evidence snippet are fabrication
 *     until proven otherwise.
 *   - "Every link must be in the retrieved set." The drafting prompt
 *     already bans unretrieved links; this is the deterministic
 *     enforcement, same philosophy as plagiarism-check.ts — don't trust
 *     the generator, diff the output against what it retrieved.
 *   - Lead/closing drift: a number stated in the FIRST or LAST paragraph
 *     that appears nowhere in the rest of the body contradicts the body
 *     — a proxy for the review's "lead and closing must match the
 *     key-facts table" (an intro promising "Nov 20" over a body that
 *     only supports "Nov 19" is exactly the class of slip the review
 *     caught by hand).
 *
 * Deterministic, no LLM call, pure — same report-only warning channel as
 * structural-tells.ts and repetition-check.ts. Deliberately NOT a gate:
 * the numerals check especially needs a false-positive burn-in against
 * real drafts before it can be allowed to block shipping.
 */
import type { VerifiedClaim } from './ports/llm.port';

export interface ConsistencyCheckResult {
  /** Number/date/time tokens in the body found in no ledger claim and no evidence content. */
  readonly unledgeredNumerals: readonly string[];
  /** Quoted spans (4+ words) that are a substring of no evidence content. */
  readonly unverifiedQuotes: readonly string[];
  /** Body links (markdown or bare) whose URL is not in the retrieved evidence set. */
  readonly unretrievedLinks: readonly string[];
  /** Numbers in the first/last paragraph that appear nowhere in the rest of the body. */
  readonly leadClosingDrift: readonly string[];
  /** False when there was no ledger AND no evidence to check against — the module no-ops. */
  readonly checked: boolean;
  readonly passed: boolean;
}

/** Bound per-category findings so a pathological draft can't bloat the job log. */
const MAX_FINDINGS = 20;
/** Quoted spans shorter than this carry too little signal to flag (stock phrases). */
const QUOTE_MIN_WORDS = 4;
/** Max flagged items shown per category in the warning, to keep it readable. */
const MAX_LISTED = 3;

// Token patterns — deliberately conservative to limit false positives.
// Spelled-out numbers are NOT matched: "fifteen" appears in ordinary prose
// far too often to be a useful grounding signal.
const MONTH_DAY_RE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}\b/i;
const CLOCK_12_RE = /\b\d{1,2}(?::\d{2})?\s?(?:a\.m\.|p\.m\.|am|pm)(?![a-z])/i;
const CLOCK_24_RE = /\b\d{1,2}:\d{2}\b/;
const PLAIN_NUMBER_RE = /\d[\d,]*(?:\.\d+)?/;
const MD_LINK_RE = /\[([^\]]*)\]\(\s*(?:<)?(https?:\/\/[^)\s>]+)/gi;
const BARE_URL_RE = /https?:\/\/[^\s<>"'()[\]]+/gi;
/** Same straight/curly double-quote extraction as plagiarism-check.ts's quotedRegions. */
const QUOTE_RE = /"([^"\n]+)"|“([^”\n]+)”/g;

/**
 * Punctuation- and case-insensitive form used for containment tests:
 * "$79.99" → "7999", "Nov 19" → "nov19". Both needle and haystack are
 * normalized identically, so a token passes when it appears ANYWHERE in
 * the combined ledger+evidence text.
 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Extracts number/date/time tokens: month+day, 12-hour clock, 24-hour
 * clock, then plain integers/decimals on the text with the specific
 * matches masked out (so "Nov 19" reports once as "Nov 19", not again as
 * "19"). URLs are stripped first — digits inside a link are covered by
 * the unretrieved-links check, not this one.
 */
function extractNumberTokens(text: string): string[] {
  const withoutLinks = text
    .replace(MD_LINK_RE, ' ')
    .replace(BARE_URL_RE, ' ');
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const token = raw.trim();
    const key = normalize(token);
    if (!key || seen.has(key)) return;
    seen.add(key);
    tokens.push(token);
  };

  let masked = withoutLinks;
  const mask = (re: RegExp) => {
    masked = masked.replace(new RegExp(re.source, 'g'), (match) => {
      push(match);
      return ' '.repeat(match.length);
    });
  };
  mask(MONTH_DAY_RE);
  mask(CLOCK_12_RE);
  mask(CLOCK_24_RE);

  for (const m of masked.matchAll(new RegExp(PLAIN_NUMBER_RE.source, 'g'))) {
    push(m[0]);
  }
  return tokens;
}

function extractQuotedSpans(text: string): string[] {
  const spans: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(QUOTE_RE)) {
    const inner = (m[1] ?? m[2] ?? '').trim();
    if (wordCount(inner) < QUOTE_MIN_WORDS) continue;
    const key = inner.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    spans.push(inner);
  }
  return spans;
}

/** Canonical form for URL comparison: lowercase, hash and trailing slashes stripped. */
function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace(/[.,;:!?]+$/, '')
    .split('#')[0]
    .replace(/\/+$/, '')
    .toLowerCase();
}

function extractLinks(text: string): string[] {
  const urls = new Map<string, string>(); // normalized -> original
  for (const m of text.matchAll(MD_LINK_RE)) {
    urls.set(normalizeUrl(m[2]), m[2]);
  }
  for (const m of text.matchAll(BARE_URL_RE)) {
    urls.set(normalizeUrl(m[0]), m[0]);
  }
  return [...urls.values()];
}

function sliceParagraphs(body: string): string[] {
  return body
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function checkConsistency(
  body: string,
  claimLedger?: readonly VerifiedClaim[],
  searchEvidence?: ReadonlyArray<{ url: string; content: string }>,
): ConsistencyCheckResult {
  const ledger = claimLedger ?? [];
  const evidence = searchEvidence ?? [];
  // Nothing to check against: no-op cleanly rather than flagging every
  // number in the body (a no-research draft has no ledger AND no evidence
  // by design, not by failure).
  if (ledger.length === 0 && evidence.length === 0) {
    return {
      unledgeredNumerals: [],
      unverifiedQuotes: [],
      unretrievedLinks: [],
      leadClosingDrift: [],
      checked: false,
      passed: true,
    };
  }

  const haystack = normalize(
    [...ledger.map((c) => c.claim), ...evidence.map((e) => e.content)].join('\n'),
  );
  const evidenceTexts = evidence.map((e) =>
    e.content.toLowerCase().replace(/\s+/g, ' '),
  );
  const evidenceUrls = new Set(evidence.map((e) => normalizeUrl(e.url)));

  // 1. Unledgered numerals.
  const unledgeredNumerals: string[] = [];
  for (const token of extractNumberTokens(body)) {
    if (!haystack.includes(normalize(token))) {
      unledgeredNumerals.push(token);
      if (unledgeredNumerals.length >= MAX_FINDINGS) break;
    }
  }

  // 2. Unverified quotes — must be a substring of at least one evidence content.
  const unverifiedQuotes: string[] = [];
  for (const span of extractQuotedSpans(body)) {
    const needle = span.toLowerCase().replace(/\s+/g, ' ');
    if (!evidenceTexts.some((text) => text.includes(needle))) {
      unverifiedQuotes.push(span);
      if (unverifiedQuotes.length >= MAX_FINDINGS) break;
    }
  }

  // 3. Unretrieved links.
  const unretrievedLinks: string[] = [];
  for (const url of extractLinks(body)) {
    if (!evidenceUrls.has(normalizeUrl(url))) {
      unretrievedLinks.push(url);
      if (unretrievedLinks.length >= MAX_FINDINGS) break;
    }
  }

  // 4. Lead/closing drift — a number in the first or last paragraph that
  //    appears nowhere in the rest of the body. Needs 2+ paragraphs to
  //    mean anything.
  const leadClosingDrift: string[] = [];
  const paragraphs = sliceParagraphs(body);
  if (paragraphs.length >= 2) {
    const first = paragraphs[0];
    const last = paragraphs[paragraphs.length - 1];
    const afterFirst = normalize(paragraphs.slice(1).join('\n'));
    const beforeLast = normalize(paragraphs.slice(0, -1).join('\n'));
    for (const token of extractNumberTokens(first)) {
      if (!afterFirst.includes(normalize(token))) {
        leadClosingDrift.push(`lead: ${token}`);
        if (leadClosingDrift.length >= MAX_FINDINGS) break;
      }
    }
    if (leadClosingDrift.length < MAX_FINDINGS && last !== first) {
      for (const token of extractNumberTokens(last)) {
        if (!beforeLast.includes(normalize(token))) {
          leadClosingDrift.push(`closing: ${token}`);
          if (leadClosingDrift.length >= MAX_FINDINGS) break;
        }
      }
    }
  }

  const passed =
    unledgeredNumerals.length === 0 &&
    unverifiedQuotes.length === 0 &&
    unretrievedLinks.length === 0 &&
    leadClosingDrift.length === 0;
  return { unledgeredNumerals, unverifiedQuotes, unretrievedLinks, leadClosingDrift, checked: true, passed };
}

/** Renders the report-only warning, or null when the article is consistent (or unchecked). */
export function buildConsistencyWarning(result: ConsistencyCheckResult): string | null {
  if (!result.checked || result.passed) return null;
  const parts: string[] = [];
  const sample = (items: readonly string[]) => {
    const shown = items.slice(0, MAX_LISTED).map((i) => `"${i}"`).join('; ');
    const more = items.length > MAX_LISTED ? ` (+${items.length - MAX_LISTED} more)` : '';
    return `${shown}${more}`;
  };
  if (result.unledgeredNumerals.length > 0) {
    parts.push(
      `${result.unledgeredNumerals.length} number/date/time token(s) in the body found in neither the claim ledger nor the retrieved evidence: ${sample(result.unledgeredNumerals)}`,
    );
  }
  if (result.unverifiedQuotes.length > 0) {
    parts.push(
      `${result.unverifiedQuotes.length} quoted span(s) of ${QUOTE_MIN_WORDS}+ words not found verbatim in any retrieved source: ${sample(result.unverifiedQuotes)}`,
    );
  }
  if (result.unretrievedLinks.length > 0) {
    parts.push(
      `${result.unretrievedLinks.length} link(s) not in the retrieved evidence set: ${sample(result.unretrievedLinks)}`,
    );
  }
  if (result.leadClosingDrift.length > 0) {
    parts.push(
      `${result.leadClosingDrift.length} number(s) in the lead/closing that appear nowhere else in the body: ${sample(result.leadClosingDrift)}`,
    );
  }
  return `Consistency check (deterministic, report-only): ${parts.join('; ')}.`;
}
