/**
 * Extract a bare host ("example.com") from whatever form --site was given:
 * a GSC-style property ("sc-domain:example.com"), a full URL
 * ("https://example.com"), or already a bare host.
 */
export function deriveSiteHost(site: string): string {
  if (site.startsWith('sc-domain:')) {
    return site.slice('sc-domain:'.length);
  }
  try {
    return new URL(site).hostname;
  } catch {
    return site;
  }
}
