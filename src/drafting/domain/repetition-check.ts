/**
 * Deterministic repetition checks — the "AI padding" tell layer.
 *
 * External review of a real EQ gaming draft (2026-10, T01 third pass)
 * flagged two mechanical patterns the banned-phrase list can't catch:
 *
 *   - Repeated hedging: "Rockstar has not confirmed" appeared ~5 times
 *     across the article — each occurrence in a DIFFERENT sentence, so
 *     no single phrase/sentence dedup catches it, but an 8-word shingle
 *     window does (the surrounding words recur).
 *   - Link stuffing: the same three external links recycled 2-3 times
 *     each, reading as auto-citation rather than editorial choice.
 *
 * Both are frequency checks over what the draft actually emitted —
 * deterministic, no LLM call, same report-only warning channel as the
 * evidence-grounding checks.
 *
 * Link stuffing is counted across every surface form a citation can
 * take in the draft: inline [text](url) destinations (angle-wrapped or
 * with balanced parentheses inside the href), autolinks (<url>), and
 * bare URLs. Hrefs are normalized (case, fragment, trailing slash and
 * sentence punctuation) before counting so the same link cited in
 * slightly different surface forms lands in one bucket — mirrors the
 * extraction shape in consistency-check.ts.
 */

/** Shingle width in words. 8 mirrors the plagiarism gate's n-gram width. */
const SHINGLE_WORDS = 8;
/** A shingle must occur at least this many times to be flagged. */
const SHINGLE_MIN_OCCURRENCES = 3;
/** Flag a link cited at least this many times. */
const LINK_MIN_OCCURRENCES = 4;
/** Max flagged items reported per category, to keep the warning readable. */
const MAX_REPORTED = 5;

/**
 * Inline markdown link: destination allows one level of balanced parentheses
 * (Wikipedia-style /wiki/Foo_(bar) hrefs) and an optional angle-bracket wrap.
 */
const MD_LINK_RE = /\[([^\]]*)\]\(\s*<?(https?:\/\/[^()\s>]*(?:\([^)]*\)[^()\s>]*)*)/gi;
/** Autolinked URL: <https://example.com/page>. */
const AUTOLINK_RE = /<(https?:\/\/[^>\s]+)>/gi;
/** Bare URL — anything the two forms above did not already consume. */
const BARE_URL_RE = /https?:\/\/[^\s<>"'()[\]]+/gi;

/** Common English function words — a shingle built only from these carries no signal. */
const FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did', 'done',
  'have', 'has', 'had', 'having', 'will', 'would', 'could', 'should', 'may', 'might', 'must',
  'can', 'cannot', 'not', 'no', 'nor', 'so', 'such', 'as', 'at', 'by', 'for', 'from', 'in',
  'into', 'of', 'on', 'onto', 'to', 'with', 'without', 'about', 'after', 'before', 'between',
  'during', 'over', 'under', 'again', 'further', 'once', 'here', 'there', 'when', 'where',
  'while', 'who', 'whom', 'whose', 'which', 'what', 'how', 'why', 'it', 'its', 'he', 'him',
  'his', 'she', 'her', 'hers', 'they', 'them', 'their', 'theirs', 'we', 'us', 'our', 'ours',
  'i', 'me', 'my', 'mine', 'you', 'your', 'yours', 'all', 'any', 'both', 'each', 'few', 'more',
  'most', 'other', 'some', 'only', 'own', 'same', 'very', 'just', 'also', 'still', 'yet',
]);

export interface RepetitionCheckResult {
  /** Distinct 8-word shingles occurring >= 3 times, with >= 3 content words. */
  readonly repeatedPhrases: readonly string[];
  /** URLs cited >= 4 times across inline links, autolinks, and bare URLs (link stuffing). */
  readonly overusedLinks: readonly { url: string; count: number }[];
  readonly passed: boolean;
}

function wordShingles(body: string): Map<string, number> {
  const words = body.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter(Boolean);
  const counts = new Map<string, number>();
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) {
    const shingle = words.slice(i, i + SHINGLE_WORDS).join(' ');
    counts.set(shingle, (counts.get(shingle) ?? 0) + 1);
  }
  return counts;
}

function hasContentWords(shingle: string): boolean {
  const content = shingle.split(' ').filter((w) => !FUNCTION_WORDS.has(w));
  return content.length >= 3;
}

/**
 * Counting key for a cited URL: trailing sentence punctuation, fragment,
 * and trailing slashes stripped, lowercased — same canonical shape as
 * consistency-check's normalizeUrl, so "https://A/b#x" and
 * "https://a/b/" land in one bucket.
 */
function normalizeHrefKey(url: string): string {
  return url
    .trim()
    .replace(/[.,;:!?]+$/, '')
    .split('#')[0]
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Every citation surface form in one frequency table, keyed by the
 * normalized href. Each regex pass masks what it counted out of the text
 * before the next pass runs, so an inline link's href is not counted a
 * second time as a bare URL. Masking is length-preserving (spaces) so match
 * offsets stay valid as positions in the ORIGINAL body. `display` keeps the
 * first-seen surface form for the warning; `firstPos` is where the citation
 * first appears, so equal-count ties order by real first appearance rather
 * than by which regex pass happened to bump the entry first.
 */
function countLinkOccurrences(body: string): Map<string, { display: string; count: number; firstPos: number }> {
  const counts = new Map<string, { display: string; count: number; firstPos: number }>();
  const bump = (raw: string, pos: number) => {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    if (!cleaned) return;
    const key = normalizeHrefKey(cleaned);
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { display: cleaned, count: 1, firstPos: pos });
  };
  const remainder = body
    .replace(MD_LINK_RE, (all, _text: string, href: string, offset: number) => {
      bump(href, offset);
      return ' '.repeat(all.length);
    })
    .replace(AUTOLINK_RE, (all, href: string, offset: number) => {
      bump(href, offset);
      return ' '.repeat(all.length);
    });
  for (const m of remainder.matchAll(BARE_URL_RE)) bump(m[0], m.index);
  return counts;
}

export function checkRepetition(body: string): RepetitionCheckResult {
  // Worst offenders first: count descending, ties broken by first-appearance
  // order. Map insertion order IS first-appearance order, and Array.prototype.
  // sort is stable, so the tiebreak is deterministic for a given body — the
  // report can't reshuffle between runs (or between processes with different
  // hash seeds) just because two items repeat equally often.
  const repeatedPhrases = [...wordShingles(body).entries()]
    .filter(([shingle, count]) => count >= SHINGLE_MIN_OCCURRENCES && hasContentWords(shingle))
    .sort(([, a], [, b]) => b - a)
    .map(([shingle]) => shingle)
    .slice(0, MAX_REPORTED);

  const overusedLinks = [...countLinkOccurrences(body).entries()]
    .filter(([, entry]) => entry.count >= LINK_MIN_OCCURRENCES)
    .sort(([, a], [, b]) => b.count - a.count || a.firstPos - b.firstPos)
    .map(([, entry]) => ({ url: entry.display, count: entry.count }))
    .slice(0, MAX_REPORTED);

  return {
    repeatedPhrases,
    overusedLinks,
    passed: repeatedPhrases.length === 0 && overusedLinks.length === 0,
  };
}

/** Renders the report-only warning, or null when nothing repeats. */
export function buildRepetitionWarning(result: RepetitionCheckResult): string | null {
  const parts: string[] = [];
  if (result.repeatedPhrases.length > 0) {
    const shown = result.repeatedPhrases
      .slice(0, 3)
      .map((p) => `"${p}"`)
      .join('; ');
    parts.push(
      `${result.repeatedPhrases.length} phrase(s) repeated ${SHINGLE_MIN_OCCURRENCES}+ times (hedging/padding tell): ${shown}`,
    );
  }
  if (result.overusedLinks.length > 0) {
    const shown = result.overusedLinks
      .slice(0, 3)
      .map((l) => `${l.url} (x${l.count})`)
      .join(', ');
    parts.push(`${result.overusedLinks.length} link(s) cited ${LINK_MIN_OCCURRENCES}+ times (link stuffing): ${shown}`);
  }
  if (parts.length === 0) return null;
  return `Repetition check (deterministic, report-only): ${parts.join('; ')}.`;
}
