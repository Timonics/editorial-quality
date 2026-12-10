/**
 * fetch_url tool support — the full-text retrieval half of Phase 3.
 *
 * web_search is snippet-only: the model sees ~2 lines per result, which
 * cannot prove "X confirmed" claims or quote a primary source. fetch_url
 * lets the model read the FULL text of a page — but only one search has
 * already surfaced in this session. That allowlist is the SSRF guard: the
 * model can deepen reading on pages OUR search infrastructure already
 * returned, never probe arbitrary internal/metadata addresses (169.254.x.x,
 * localhost, file://, etc.) that a model-requested URL might name.
 *
 * Split into pure functions (`isFetchAllowed`, `htmlToText`) and one IO
 * function (`fetchAndExtract`) so the allowlist decision and the HTML
 * stripping are unit-testable without network. IO stays in infrastructure;
 * the decision logic would be at home in domain/, but it is only ever used
 * here, so it lives beside its consumer (same pattern as the adapters'
 * historyHasToolBlocks helpers).
 */

/** Hard cap on the raw response body read — primary-source pages can be huge; we only need the head. */
const MAX_RAW_BYTES = 100 * 1024;
/** Cap on the cleaned text returned to the model — long pages would otherwise eat the context window. */
const MAX_RETURNED_CHARS = 8 * 1024;
/** Abort the fetch after this long — a slow target must never stall the tool loop. */
const FETCH_TIMEOUT_MS = 20_000;

/**
 * Decides whether `url` may be fetched: it must EXACTLY match (after
 * normalization) a URL this session's web_search already returned, OR
 * live on a primary-domain allowlist (see below).
 * Deliberately full-URL, not origin, for the search-hit arm: origin-granular
 * would let the model fetch ANY path on a domain search surfaced once
 * ("/internal/", admin endpoints on the same host), which defeats the
 * guard's purpose. Normalization strips the hash fragment and a trailing
 * slash so a model that appends "#section" or a stray "/" to a known URL
 * still matches.
 *
 * Round-2 external review (2026-10): primary sources (the Newswire post,
 * the store listing itself) are often NOT surfaced by search, so a pure
 * search-hit allowlist can block the exact pages the "confirmed needs a
 * primary source" rule requires. The `primaryDomains` parameter +
 * `primaryDomainAllowlist()` carve out an explicit escape hatch: ANY URL
 * on a listed primary domain is fetchable without a prior search hit.
 * The allowlist is host-granular, curated, and operator-controlled via
 * the FETCH_URL_PRIMARY_DOMAINS env var (comma-separated hostnames,
 * overriding the default below) — never model input — and the SSRF
 * guard's private/loopback protections in normalizeUrl still apply to
 * allowlisted hosts.
 */
export function isFetchAllowed(
  url: string,
  allowedUrls: Iterable<string>,
  primaryDomains?: readonly string[],
): boolean {
  const target = normalizeUrl(url);
  if (target === null) return false;
  // Private/loopback/metadata hosts are rejected REGARDLESS of the allowlist
  // — the exact-match arm below would otherwise admit a search result or
  // brief-listed URL that names an internal address (live hole found 2026-10
  // while wiring requiredSources into the allowlist: 'http://169.254.169.254/…'
  // passed the moment it appeared in the allowed set).
  try {
    if (isPrivateHost(new URL(target).hostname)) return false;
  } catch {
    // normalizeUrl already vetted the URL; a parse failure here is
    // defensive only.
  }
  const domains = primaryDomains ?? primaryDomainAllowlist();
  try {
    const host = new URL(target).hostname.toLowerCase().replace(/^www\./, '');
    if (domains.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  } catch {
    // normalizeUrl already vetted the URL; a parse failure here is
    // defensive only.
  }
  for (const allowed of allowedUrls) {
    const normalized = normalizeUrl(allowed);
    if (normalized !== null && normalized === target) return true;
  }
  return false;
}

/**
 * True for loopback, RFC1918, link-local and metadata hosts that must never
 * be fetched no matter what the allowlist says. Covers IPv4 literals by
 * prefix, the bracketed IPv6 forms URL.hostname returns, and the
 * localhost names.
 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split('.').map((n) => Number(n));
    return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return false;
}

/** Default primary-domain allowlist, overridable via FETCH_URL_PRIMARY_DOMAINS. */
export const DEFAULT_PRIMARY_DOMAINS: readonly string[] = [
  'rockstargames.com',
  'playstation.com',
  'xbox.com',
  'nintendo.com',
  'steampowered.com',
  'epicgames.com',
  'businesswire.com',
  'prnewswire.com',
];

let cachedAllowlist: readonly string[] | null = null;

/**
 * The effective primary-domain allowlist: FETCH_URL_PRIMARY_DOMAINS
 * (comma-separated hostnames) when set, otherwise the default. Cached per
 * process — this is config, not per-request state.
 */
export function primaryDomainAllowlist(): readonly string[] {
  if (cachedAllowlist) return cachedAllowlist;
  const env = process.env.FETCH_URL_PRIMARY_DOMAINS;
  cachedAllowlist = env
    ? env.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_PRIMARY_DOMAINS;
  return cachedAllowlist;
}

function normalizeUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const path = parsed.pathname.length > 1 && parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${parsed.search}`;
}

/**
 * Minimal HTML-to-text: drops script/style/noscript/iframe/template blocks,
 * strips remaining tags, unescapes the common entities, collapses runs of
 * whitespace. Deliberately not a real parser (~20 lines, zero deps) — it
 * only needs to make a fetched page readable enough for the model to find
 * and quote the load-bearing sentence; rendering fidelity is out of scope.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|iframe|template|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Statuses worth retrying: 429 (rate-limit — the common answer from
 * support.google.com and other manufacturer pages to a datacenter fetch)
 * and the transient 5xx family. 4xx errors other than 429 are permanent
 * (403/404 won't heal on retry) and fail immediately.
 */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
/** Backoff before retry attempt 2 and 3. Overridable per call (tests). */
const DEFAULT_RETRY_DELAYS_MS = [2_000, 6_000] as const;
const MAX_ATTEMPTS = DEFAULT_RETRY_DELAYS_MS.length + 1;
/**
 * Browser-like UA. Google's support pages (and several manufacturer
 * sites) 429 the old 'eq-ce-research-bot' UA on sight from datacenter IPs;
 * a standard browser UA gets a fairer rate-limit budget. The fetch remains
 * read-only and same-purpose — this is the operator-vetted source reader,
 * not a crawler.
 */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export type FetchExtractResult =
  | { readonly ok: true; readonly text: string; readonly truncated: boolean }
  | { readonly ok: false; readonly error: string };

type FetchAttemptResult =
  | { readonly ok: true; readonly text: string; readonly truncated: boolean }
  | { readonly ok: false; readonly error: string; readonly retryable: boolean };

export interface FetchAndExtractOptions {
  /** Backoff delays before retry attempts (after a 429/5xx). Defaults to [2000, 6000] — 3 attempts total. */
  readonly retryDelaysMs?: readonly number[];
}

/**
 * Fetches `url` (20s timeout per attempt, ~100KB cap) and returns the first
 * ~8KB of cleaned text. Never throws: non-2xx, network failure, and timeout
 * all come back as { ok: false, error } so the adapter can report them to
 * the model as a tool_result error and the loop continues.
 *
 * Retries up to 3 attempts on 429/5xx with backoff (live need, 2026-10-23:
 * support.google.com answers the first datacenter fetch with 429; a retry
 * moments later usually gets through).
 */
export async function fetchAndExtract(url: string, options?: FetchAndExtractOptions): Promise<FetchExtractResult> {
  const delays = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  let last: FetchExtractResult = { ok: false, error: 'Fetch failed: unknown error' };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const outcome = await fetchOnce(url);
    if (outcome.ok || !outcome.retryable || attempt === MAX_ATTEMPTS - 1) {
      last = outcome.ok ? outcome : { ok: false, error: outcome.error };
      break;
    }
    last = { ok: false, error: outcome.error };
    const jitter = Math.floor(Math.random() * 500);
    await new Promise((resolve) => setTimeout(resolve, delays[attempt] + jitter));
  }
  return last;
}

async function fetchOnce(url: string): Promise<FetchAttemptResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'user-agent': BROWSER_UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
      });
    } catch (e) {
      const err = e as Error;
      const reason = controller.signal.aborted ? `timed out after ${FETCH_TIMEOUT_MS / 1000}s` : err.message;
      // Not retried: a refused/DNS-failed connection rarely heals in seconds,
      // and each attempt costs up to FETCH_TIMEOUT_MS of tool-loop budget.
      return { ok: false, error: `Fetch failed: ${reason}`, retryable: false };
    }
    if (!response.ok) {
      return {
        ok: false,
        error: `Fetch failed: HTTP ${response.status} ${response.statusText}`.trim(),
        retryable: RETRYABLE_STATUSES.has(response.status),
      };
    }
    const reader = response.body?.getReader();
    if (!reader) {
      // No body stream (e.g. a 204) — nothing to extract.
      return { ok: true, text: '', truncated: false };
    }
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (received >= MAX_RAW_BYTES) break;
    }
    const raw = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    const text = htmlToText(raw);
    return {
      ok: true,
      text: text.slice(0, MAX_RETURNED_CHARS),
      truncated: text.length > MAX_RETURNED_CHARS || received >= MAX_RAW_BYTES,
    };
  } finally {
    clearTimeout(timer);
  }
}
