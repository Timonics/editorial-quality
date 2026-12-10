/**
 * Mechanism A, step 2: the measured SERP landscape.
 *
 * When a draft job carries an operator-supplied `targetQuery`, the pipeline
 * measures what ACTUALLY ranks for that query today — top results from
 * SearXNG, each top page fetched and its H2/H3 headings + word count
 * extracted mechanically — and turns that into two deterministic signals:
 *
 *   - `subtopics`: normalized H2/H3 heading texts from the ranking pages,
 *     ranked by how many DISTINCT results carry each one. This is the
 *     "what does a page that ranks for this query have to cover" list —
 *     mechanically extracted, never model-claimed.
 *   - `entities`: capitalized 2-3 word n-grams (proper-noun-ish phrases)
 *     that recur across the ranking pages' titles/fetched text.
 *
 * Everything here is pure: `buildSerpLandscape` takes the search items and
 * the already-fetched page HTML and returns the landscape. Network IO lives
 * in seo/infrastructure/serp-landscape.builder.ts. That separation is the
 * same one mechanical-metrics.ts keeps (pure counting vs. the adapter that
 * calls it), and it's what makes the ranking logic unit-testable against
 * fixture HTML without touching SearXNG or the network.
 *
 * All constants below are provisional/adjustable, documented like every
 * other RANGES entry in mechanical-metrics.ts — they will need recalibration
 * once real target-query drafts exist to compare against.
 */

import { htmlToText } from '../../drafting/infrastructure/llm/fetch-url-content';
import { tokenize } from '../../eq-ce/style-vector';
import type { WebSearchResultItem } from '../../drafting/domain/ports/web-search.port';

/**
 * How many top search results the landscape measures. Chosen as 5 —
 * deep enough to see the consensus subtopic set, shallow enough that
 * fetching every page stays cheap (~5 fetches of ~100KB each). The same
 * value drives WebSearchPort.search's maxResults at the call site.
 */
export const SERP_TOP_N = 5;

/**
 * Cap on H2/H3 headings kept per fetched page. Pages can carry dozens of
 * boilerplate headings (related-posts widgets, footer nav); past ~20 the
 * marginal heading is noise, not signal.
 */
export const SERP_MAX_HEADINGS_PER_PAGE = 20;

/**
 * Cap on the ranked subtopic list. 12 covers the observed consensus of a
 * typical informational SERP without flooding the prompt or the coverage
 * metric with long-tail variants of the same section.
 */
export const SERP_MAX_SUBTOPICS = 12;

/** Cap on the entity list — enough for the named products/people/orgs a draft should feature. */
export const SERP_MAX_ENTITIES = 10;

/** Max chars of fetched page text scanned for entity extraction — entities live in the head of the article. */
const ENTITY_SCAN_CHARS = 4_000;

/**
 * Cap on secondary (supporting) keywords measured alongside the primary
 * target query (Mechanism A2). Each extra query costs one SearXNG search
 * plus up to SERP_TOP_N page fetches, so the cap keeps the pre-draft
 * measurement bounded; past ~5 supporting keywords the marginal subtopic
 * signal is long-tail noise anyway.
 */
export const MAX_SECONDARY_QUERIES = 5;

/** Minimum word count of a normalized heading for it to count as a subtopic. */
const MIN_HEADING_WORDS = 2;

/** Words that never start a countable entity n-gram (articles/pronouns/auxiliaries in title case). */
const ENTITY_LEADING_STOPWORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'your', 'you', 'how', 'what', 'why', 'when', 'where',
  'is', 'are', 'was', 'were', 'be', 'to', 'in', 'on', 'for', 'of', 'and', 'but', 'with', 'from', 'at', 'by',
]);

/** One ranking page in the measured landscape. `fetched === false` means the page fetch failed and only the SearXNG snippet is known. */
export interface SerpPageResult {
  readonly url: string;
  readonly title: string;
  /** Normalized (lowercase, punctuation-stripped) H2/H3 heading texts; empty on snippet fallback. */
  readonly headings: readonly string[];
  /** Word count of the fetched page's visible text; 0 on snippet fallback. */
  readonly wordCount: number;
  /** The SearXNG snippet — the fallback evidence when the page itself could not be fetched. */
  readonly snippet: string;
  readonly fetched: boolean;
}

/**
 * The measured landscape for one target query. Persisted as a per-job
 * artifact (key `serp-landscape`) so a pipeline restart reuses it instead
 * of re-fetching; TTL-checked by DraftJobStore like the research bundle.
 */
export interface SerpLandscape {
  readonly query: string;
  /** ISO timestamp of when the landscape was measured. */
  readonly fetchedAt: string;
  readonly results: readonly SerpPageResult[];
  /** Ranked subtopics: normalized heading texts, most cross-result frequent first. */
  readonly subtopics: readonly string[];
  /** Capitalized 2-3 word n-grams recurring across the ranking pages. */
  readonly entities: readonly string[];
}

/** Maps a result URL to its fetched raw HTML. Missing URL = fetch failed → snippet fallback. */
export type FetchedPages = ReadonlyMap<string, string>;

/** Strips inner tags, decodes the common entities, collapses whitespace. */
function cleanInline(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes a heading for cross-page dedupe/ranking: lowercase,
 * punctuation removed (keep letters/digits/spaces), whitespace collapsed.
 * Returns null for junk — empty, no letters, or a single short word that
 * can't carry subtopic meaning ("faq", "more", a bare year).
 */
export function normalizeHeadingText(raw: string): string | null {
  const cleaned = cleanInline(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 3 || !/[a-z]/.test(cleaned)) return null;
  if (cleaned.split(' ').length < MIN_HEADING_WORDS && cleaned.length < 8) return null;
  return cleaned;
}

/**
 * Mechanical H2/H3 extraction from raw page HTML — a regex over
 * `<h2>/<h3>` tags, not a real parser (same house style as strip-markdown.ts
 * and fetch-url-content.ts's htmlToText: good enough, zero deps). We
 * deliberately do NOT use @extractus/article-extractor (devDependency only —
 * promoting it to a runtime dependency for this would violate the
 * dependency-light design). Returns normalized heading texts, capped at
 * SERP_MAX_HEADINGS_PER_PAGE.
 */
export function extractPageHeadings(html: string): string[] {
  const headings: string[] = [];
  const re = /<h([23])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null && headings.length < SERP_MAX_HEADINGS_PER_PAGE) {
    const normalized = normalizeHeadingText(match[2]);
    if (normalized) headings.push(normalized);
  }
  return headings;
}

/**
 * Capitalized 2-3 word n-grams from a text (titles, fetched page heads) —
 * the mechanical proxy for named entities. A window qualifies when every
 * word starts uppercase (digits allowed: "Windows 10", "Galaxy S26") and
 * the first word isn't a title-case stopword ("The", "How"). Both 2- and
 * 3-word windows are collected so "One UI 9" (3) and "Samsung Galaxy" (2)
 * both register.
 */
export function extractCapitalizedNGrams(text: string): string[] {
  const words = text.match(/[A-Za-z0-9]+/g) ?? [];
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) {
    for (const n of [2, 3]) {
      if (i + n > words.length) continue;
      const window = words.slice(i, i + n);
      const startsWithStopword = ENTITY_LEADING_STOPWORDS.has(window[0].toLowerCase());
      const allCapitalized = window.every((w) => /^[A-Z0-9]/.test(w) || /^\d/.test(w));
      if (!startsWithStopword && allCapitalized) found.push(window.join(' '));
    }
  }
  return found;
}

/**
 * Builds the measured landscape. Pure and deterministic: same search items
 * + same fetched pages → same landscape. Subtopics rank by the number of
 * DISTINCT results carrying each normalized heading (a heading repeated
 * on one page counts once — intra-page repetition is nav boilerplate, not
 * consensus), ties broken by first appearance. The query's own normalized
 * form is excluded from subtopics (every page repeats it; it carries no
 * coverage information). Entities rank the same way over titles + the
 * head of each fetched page.
 */
export function buildSerpLandscape(
  query: string,
  searchItems: readonly WebSearchResultItem[],
  fetchedPages: FetchedPages,
  fetchedAt: string = new Date().toISOString(),
): SerpLandscape {
  const results: SerpPageResult[] = searchItems.slice(0, SERP_TOP_N).map((item) => {
    const html = fetchedPages.get(item.url);
    if (html === undefined) {
      return {
        url: item.url,
        title: item.title,
        headings: [],
        wordCount: 0,
        snippet: item.content,
        fetched: false,
      };
    }
    return {
      url: item.url,
      title: item.title,
      headings: extractPageHeadings(html),
      wordCount: tokenize(htmlToText(html)).length,
      snippet: item.content,
      fetched: true,
    };
  });

  const normalizedQuery = normalizeHeadingText(query);
  const subtopicCounts = new Map<string, { count: number; firstSeen: number }>();
  let order = 0;
  for (const result of results) {
    const seenOnThisPage = new Set<string>();
    for (const heading of result.headings) {
      if (heading === normalizedQuery || seenOnThisPage.has(heading)) continue;
      seenOnThisPage.add(heading);
      const entry = subtopicCounts.get(heading);
      if (entry) entry.count += 1;
      else subtopicCounts.set(heading, { count: 1, firstSeen: order++ });
    }
  }
  const subtopics = [...subtopicCounts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].firstSeen - b[1].firstSeen)
    .slice(0, SERP_MAX_SUBTOPICS)
    .map(([heading]) => heading);

  const entityCounts = new Map<string, { count: number; firstSeen: number }>();
  order = 0;
  for (const result of results) {
    const grams = new Set([
      ...extractCapitalizedNGrams(result.title),
      ...(result.fetched ? extractCapitalizedNGrams(cleanInline(fetchedPages.get(result.url) ?? '').slice(0, ENTITY_SCAN_CHARS)) : []),
    ]);
    for (const gram of grams) {
      const entry = entityCounts.get(gram);
      if (entry) entry.count += 1;
      else entityCounts.set(gram, { count: 1, firstSeen: order++ });
    }
  }
  const entities = [...entityCounts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].firstSeen - b[1].firstSeen)
    .slice(0, SERP_MAX_ENTITIES)
    .map(([gram]) => gram);

  return { query, fetchedAt, results, subtopics, entities };
}

/**
 * Normalizes the operator-supplied secondary keyword list: trims, drops
 * empties, dedupes case-insensitively, drops anything identical to the
 * primary query, and caps at MAX_SECONDARY_QUERIES. Every consumer
 * (landscape measurement, prompt, metrics) takes the list through this
 * one function so they can never disagree about what the secondaries are.
 */
export function normalizeSecondaryQueries(primaryQuery: string, raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of raw) {
    const trimmed = q.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length === 0 || seen.has(key)) continue;
    if (key === primaryQuery.trim().toLowerCase()) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_SECONDARY_QUERIES) break;
  }
  return out;
}

/**
 * Merges the primary query's measured landscape with the (best-effort)
 * secondary landscapes into the single landscape the prompt and the
 * coverage metric consume (Mechanism A2).
 *
 * The merge is rank-preserving union: primary subtopics/entities keep
 * their measured order (they are the consensus for the query the draft
 * must rank for), then secondary-only items join in their own measured
 * order. Both lists re-cap at the standard limits, so adding secondaries
 * can displace the primary's tail — by design, a subtopic only one
 * ranking page for a secondary query carries is weaker evidence than the
 * primary's consensus head. Results stay the PRIMARY's pages: they are
 * the "what ranks for the target query" evidence; secondary landscapes
 * contribute subtopics/entities only.
 */
export function mergeSerpLandscapes(primary: SerpLandscape, secondaries: readonly SerpLandscape[]): SerpLandscape {
  if (secondaries.length === 0) return primary;

  const mergeRanked = (primaryList: readonly string[], secondaryLists: readonly (readonly string[])[]): string[] => {
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const item of primaryList) {
      if (seen.has(item)) continue;
      seen.add(item);
      merged.push(item);
    }
    for (const list of secondaryLists) {
      for (const item of list) {
        if (seen.has(item)) continue;
        seen.add(item);
        merged.push(item);
      }
    }
    return merged;
  };

  return {
    query: primary.query,
    fetchedAt: primary.fetchedAt,
    results: primary.results,
    subtopics: mergeRanked(primary.subtopics, secondaries.map((s) => s.subtopics)).slice(0, SERP_MAX_SUBTOPICS),
    entities: mergeRanked(primary.entities, secondaries.map((s) => s.entities)).slice(0, SERP_MAX_ENTITIES),
  };
}
