/**
 * Run-source log cleanup — what gets persisted in DraftArticleResult.sources.
 *
 * Why this exists (live run 2026-10-21, Samsung One UI 9 brief): the
 * adapters record EVERY URL a web_search call returned, verbatim, into the
 * `sources` set that ships with the draft's manifest. That log is meant to
 * be a human audit trail of what the model saw; in practice a single run
 * persisted 209 entries, including:
 *   - the same page dozens of times through Bing click-tracking redirects
 *     (samsung.com URLs that differ only by a `?msockid=...` param counted
 *     as distinct sources),
 *   - outright junk no operator wants in an audit log (adult livestream
 *     domains, camping shops, kitchen-door stores — the search tool's
 *     wanderings on vague queries).
 *
 * These helpers clean the log at write time. They touch ONLY the persisted
 * `sources` set — the `evidence` map (keyed by raw URL, consumed by the
 * plagiarism/grounding gates) is deliberately left untouched, and no URL is
 * ever hidden from the model: junk results are still returned to it as
 * search results, they just don't land in the permanent record.
 */

/**
 * Query params that exist purely for click/tracking purposes. Stripped
 * before a URL is persisted so redirect-wrapped copies of the same page
 * collapse into one entry. Kept conservative — anything that could carry
 * real routing state (search params on a store page, a post id) stays.
 */
const TRACKING_PARAMS = new Set([
  'msockid',
  'msclkid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'spm',
  'ref',
  'referrer',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_source_platform',
  'utm_creative_format',
  'utm_marketing_tactic',
]);

/**
 * Normalizes a URL for the persisted sources log: lowercase host, drop the
 * hash, strip tracking params, drop a trailing slash. Returns null when the
 * URL cannot be parsed or is not http(s) — those never enter the log.
 */
export function normalizeSourceLogUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.hash = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) parsed.searchParams.delete(key);
  }
  let path = parsed.pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${parsed.search}`;
}

/**
 * Domains that must never appear in the persisted run log — adult/streaming
 * spam that search engines occasionally return on vague queries. Suffix
 * match (xhamsterlive.com is covered by xhamster.com). Model-visible
 * behavior is unchanged: results on these domains still reach the model as
 * search output; they are simply not written into the permanent record.
 */
export const JUNK_SOURCE_DOMAINS: readonly string[] = [
  'xhamster.com',
  'xhamsterlive.com',
  'pornhub.com',
  'xvideos.com',
  'xnxx.com',
  'redtube.com',
  'youporn.com',
  'spankbang.com',
  'livejasmin.com',
  'stripchat.com',
  'bongacams.com',
  'chaturbate.com',
  'cam4.com',
];

/**
 * True when the URL's host is on the junk blocklist (exact host or
 * subdomain of a listed domain).
 */
export function isJunkSourceDomain(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return JUNK_SOURCE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Records one search-result URL into the persisted `sources` set: normalize
 * first (so tracking-param duplicates collapse), skip unparsable URLs and
 * junk domains. Returns true when the entry was added. The raw URL stays
 * available to the caller for the evidence map — this decision is about the
 * log only.
 */
export function recordRunSource(sources: Set<string>, rawUrl: string): boolean {
  if (isJunkSourceDomain(rawUrl)) return false;
  const normalized = normalizeSourceLogUrl(rawUrl);
  if (normalized === null) return false;
  sources.add(normalized);
  return true;
}
