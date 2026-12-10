/**
 * A third-party search service is outside our trust boundary: a
 * compromised/malicious result could carry a `javascript:`/`data:` URL,
 * which the drafting pipeline would otherwise pass straight through into
 * an article's real sources. Only http(s) is a legitimate source citation.
 */
export function isSafeHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
