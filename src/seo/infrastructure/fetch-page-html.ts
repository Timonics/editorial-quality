/**
 * Raw-page fetch for the SERP landscape builder. Kept separate from
 * drafting's fetch-url-content.ts on purpose: the research tool loop's
 * fetchAndExtract returns CLEANED TEXT (headings flattened away — useless
 * for subtopic extraction), while the landscape needs the raw HTML so
 * extractPageHeadings can see the h2/h3 tags. Same safety posture
 * though: the SSRF guard (isFetchAllowed) decides what may be fetched —
 * every URL here comes straight from SearXNG results, so it passes the
 * search-hit exact-match arm — and a failed fetch is a soft null, never a
 * throw (the builder falls back to the snippet).
 */

import { isFetchAllowed } from '../../drafting/infrastructure/llm/fetch-url-content';

/** Abort the fetch after this long — a slow target must never stall the pre-draft stage. */
const FETCH_TIMEOUT_MS = 15_000;
/** Cap on the raw response body — the head of the page carries every heading we need. */
const MAX_RAW_BYTES = 300 * 1024;
/** Browser-like UA, same rationale as fetch-url-content.ts: several sites 429 a datacenter bot UA on sight. */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export type FetchPageHtmlResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly error: string };

/**
 * Fetches `url` and returns the first ~300KB of raw HTML. Never throws:
 * non-2xx, network failure, and timeout all come back as { ok: false }.
 * The SSRF guard runs first — the URL must be one of `allowedUrls` (the
 * SearXNG results for this query) or a primary-domain-allowlist host.
 */
export async function fetchPageHtml(url: string, allowedUrls: readonly string[]): Promise<FetchPageHtmlResult> {
  if (!isFetchAllowed(url, allowedUrls)) {
    return { ok: false, error: `Fetch blocked by SSRF guard: ${url}` };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'user-agent': BROWSER_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });
    if (!response.ok) {
      return { ok: false, error: `Fetch failed: HTTP ${response.status} ${response.statusText}`.trim() };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: true, html: '' };
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (received >= MAX_RAW_BYTES) break;
    }
    return { ok: true, html: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8') };
  } catch (e) {
    const reason = controller.signal.aborted ? `timed out after ${FETCH_TIMEOUT_MS / 1000}s` : (e as Error).message;
    return { ok: false, error: `Fetch failed: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}
