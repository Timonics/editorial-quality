import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { SiteThreshold } from '../domain/threshold';

/**
 * Persists per-site calibrated thresholds to `~/.eq-ce/site-thresholds/<site>.json`
 * — a shared file under ~/.eq-ce, so the CLI and the NestJS service always
 * read the same calibration without needing a database (DATABASE_URL
 * is unreliably configured in this PoC environment).
 */
const SITE_THRESHOLDS_DIR = join(homedir(), '.eq-ce', 'site-thresholds');

/** Site identifiers (e.g. "sc-domain:example.com") can contain characters invalid in a filename — sanitize, don't assume. */
function fileNameFor(site: string): string {
  return `${site.replace(/[^a-zA-Z0-9.-]+/g, '_')}.json`;
}

export async function loadSiteThreshold(site: string): Promise<SiteThreshold | null> {
  try {
    const raw = await fs.readFile(join(SITE_THRESHOLDS_DIR, fileNameFor(site)), 'utf-8');
    return JSON.parse(raw) as SiteThreshold;
  } catch {
    return null;
  }
}

export async function persistSiteThreshold(threshold: SiteThreshold): Promise<void> {
  await fs.mkdir(SITE_THRESHOLDS_DIR, { recursive: true });
  const raw = JSON.stringify(threshold, null, 2) + '\n';
  await fs.writeFile(join(SITE_THRESHOLDS_DIR, fileNameFor(threshold.site)), raw, { mode: 0o600 });
}
