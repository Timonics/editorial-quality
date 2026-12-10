/**
 * Deterministic grounding checks — the output-vs-evidence diff layer.
 *
 * Philosophy (same as the plagiarism gate): never trust the generator's
 * self-reported carefulness; compare what it WROTE against what it
 * RETRIEVED. Two checks, both report-only (warnings, not ship-stoppers):
 *
 *   1. Citation check — every URL the draft links must come from the
 *      search evidence the model was actually shown. A cited URL that is
 *      not in the retrieved set is treated as fabricated, because that
 *      is how fabricated citations present: a real outlet's name on a
 *      URL the model pattern-matched rather than fetched (observed on a
 *      real draft, 2026-10: a Businesswire article ID invented wholesale
 *      while the real release URL was one the pipeline had retrieved).
 *
 *   2. Numeric grounding — numbers with 2+ digits in the draft should
 *      appear in some retrieved evidence snippet. A number that appears
 *      nowhere in the research is a candidate invented statistic ("267
 *      participants", "150GB"). Deliberately report-only and expected to
 *      have false positives: legitimately DERIVED numbers (timezone
 *      conversions, "48 days away", percentages computed from retrieved
 *      figures) will not appear verbatim in snippets. The warning tells
 *      the operator "verify these", not "these are wrong".
 *
 * Both checks take the same evidence shape as the plagiarism gate —
 * `searchEvidence` carried by DraftArticleResult — so the use case can
 * run them against the identical copy surface with identical rationale.
 */

export interface CitationCheckResult {
  /** Raw hrefs found in the body (markdown links + bare URLs), deduped, order of appearance. */
  readonly citedUrls: readonly string[];
  /** Cited URLs whose normalized form is absent from the retrieved evidence. */
  readonly unverifiedUrls: readonly string[];
  /** Number of evidence entries the check ran against. */
  readonly evidenceCount: number;
  /** True when nothing is cited, or every cited URL is in the retrieved set. */
  readonly passed: boolean;
}

export interface NumericGroundingResult {
  /** Numbers (2+ digits) from the body found in NO evidence snippet. */
  readonly unsupportedNumbers: readonly string[];
  readonly evidenceCount: number;
  /** True when nothing is unsupported. */
  readonly passed: boolean;
}

export interface EvidenceGroundingResult {
  readonly citations: CitationCheckResult;
  readonly numbers: NumericGroundingResult;
}

/** Query params that never distinguish two pages for grounding purposes. */
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid',
  'spm', 'ref', 'ref_src', 'pvid', 'mcid',
]);

/** Extracts http(s) hrefs from a markdown body: [text](url) links first, then bare URLs. */
export function extractCitedUrls(body: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const url = raw.trim().replace(/[.,;:!?'")\]]+$/, '');
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    found.push(url);
  };
  // Markdown links: [text](url) — url may be wrapped in <>, may have a title.
  // The (?<!!) lookbehind excludes image syntax ![alt](url), which is media,
  // not a citation.
  for (const m of body.matchAll(/(?<!!)\[([^\]]*)\]\(\s*(?:<)?(https?:\/\/[^)\s>]+)(?:>)?(?:\s+[^)]*)?\)/gi)) {
    push(m[2]);
  }
  // Bare URLs (deduped by `seen` against the markdown pass). A URL sitting
  // directly inside `](...)` is a markdown href — the markdown pass above
  // already decided whether it counts (images excluded, links kept) — so
  // the bare-URL pass must not re-ingest it.
  for (const m of body.matchAll(/https?:\/\/[^\s<>"'()`]+/gi)) {
    if (m.index > 1 && body.slice(m.index - 2, m.index) === '](') continue;
    push(m[0]);
  }
  return found;
}

/**
 * Normalizes a URL for evidence-vs-citation comparison: scheme dropped
 * (http≡https — a store redirect does not make a different page), host
 * lowercased with leading `www.` stripped, default port dropped, hash
 * dropped, tracking query params dropped, remaining query params sorted,
 * path trailing slash and `/index.html` stripped. Comparison-relevant
 * differences only; anything fancier risks hiding real mismatches.
 */
export function normalizeUrlForComparison(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw.toLowerCase();
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const port = parsed.port && parsed.port !== '80' && parsed.port !== '443' ? `:${parsed.port}` : '';
  const path = parsed.pathname.replace(/\/index\.html?$/i, '').replace(/\/+$/, '');
  const params = [...parsed.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAMS.has(k.toLowerCase()) && !k.toLowerCase().startsWith('utm_'))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length
    ? '?' + params.map(([k, v]) => `${k}=${v}`).join('&')
    : '';
  return `${host}${port}${path}${query}`;
}

/**
 * A cited URL passes when its normalized form exactly matches a
 * retrieved URL, or when it is an ANCESTOR of one (citing
 * example.com/news when the retrieved evidence was
 * example.com/news/article is legitimate — the section page is what the
 * reader can act on). The reverse is NOT allowed: citing a more specific
 * URL than anything retrieved means the model invented the deep link.
 */
export function checkCitations(
  body: string,
  evidence: ReadonlyArray<{ url: string; content: string }>,
): CitationCheckResult {
  const citedUrls = extractCitedUrls(body);
  const retrieved = evidence.map((e) => normalizeUrlForComparison(e.url));
  const unverifiedUrls = citedUrls.filter((cited) => {
    const norm = normalizeUrlForComparison(cited);
    return !retrieved.some((r) => r === norm || r.startsWith(`${norm}/`));
  });
  return {
    citedUrls,
    unverifiedUrls,
    evidenceCount: evidence.length,
    passed: unverifiedUrls.length === 0,
  };
}

/** Max digits-worth of numbers reported in a warning, to keep it operator-readable. */
const MAX_REPORTED_NUMBERS = 15;
/** Numbers with fewer significant digits than this are too ubiquitous to check. */
const MIN_DIGITS = 2;

/**
 * Extracts numeric tokens (2+ digits, commas tolerated) from the body and
 * returns those absent from every evidence snippet. The evidence haystack
 * is comma-stripped so "1,000" in the draft matches "1000" in a snippet.
 * Single-digit numbers (list counts, "9 p.m.") are skipped — they produce
 * noise far more often than signal. When there is no evidence at all the
 * check passes trivially: a no-research draft is a different problem,
 * reported elsewhere, and flagging every number in it would be pure noise.
 */
export function findUnsupportedNumbers(
  body: string,
  evidence: ReadonlyArray<{ url: string; content: string }>,
): string[] {
  if (evidence.length === 0) return [];
  const haystack = evidence
    .map((e) => e.content)
    .join('\n')
    .replace(/,/g, '')
    .toLowerCase();
  const unsupported: string[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const raw = m[0];
    const digits = raw.replace(/[,.]/g, '');
    if (digits.length < MIN_DIGITS) continue;
    const normalized = raw.replace(/,/g, '');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (!haystack.includes(normalized)) unsupported.push(normalized);
    if (unsupported.length >= MAX_REPORTED_NUMBERS) break;
  }
  return unsupported;
}

export function checkEvidenceGrounding(
  body: string,
  evidence: ReadonlyArray<{ url: string; content: string }>,
): EvidenceGroundingResult {
  const unsupportedNumbers = findUnsupportedNumbers(body, evidence);
  return {
    citations: checkCitations(body, evidence),
    numbers: {
      unsupportedNumbers,
      evidenceCount: evidence.length,
      passed: unsupportedNumbers.length === 0,
    },
  };
}

/**
 * Renders the report-only warning for the job's `warning` field, or null
 * when both checks pass. Lists are truncated (3 URLs / 6 numbers + "N
 * more") so the warning stays a signal, not a log dump.
 */
export function buildGroundingWarning(result: EvidenceGroundingResult): string | null {
  const parts: string[] = [];
  if (!result.citations.passed) {
    const shown = result.citations.unverifiedUrls.slice(0, 3).join(', ');
    const more =
      result.citations.unverifiedUrls.length > 3
        ? ` (+${result.citations.unverifiedUrls.length - 3} more)`
        : '';
    parts.push(
      `${result.citations.unverifiedUrls.length} cited link(s) not found in retrieved research — possible fabricated URLs, verify before shipping: ${shown}${more}`,
    );
  }
  const unsupported = result.numbers.unsupportedNumbers;
  if (unsupported.length > 0) {
    const shown = unsupported.slice(0, 6).join(', ');
    const more = unsupported.length > 6 ? ` (+${unsupported.length - 6} more)` : '';
    parts.push(
      `${unsupported.length} number(s) in the draft appear in no retrieved source snippet — possibly derived or invented, verify against sources: ${shown}${more}`,
    );
  }
  if (parts.length === 0) return null;
  return `Grounding check (deterministic, report-only): ${parts.join('; ')}.`;
}
