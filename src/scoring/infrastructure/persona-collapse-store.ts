import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { SitePersonaCollapseVerdict } from '../domain/persona-collapse';

/**
 * Persists per-site persona-collapse verdicts to
 * `~/.eq-ce/persona-collapse/<site>.json` — same shared-file convention
 * the codebase already uses (site-threshold-store):
 * CLI and NestJS service both read the same files without needing a database.
 *
 * Note: this store is intentionally PASSIVE — it loads and persists
 * verdicts produced by a future `eq-ce check-persona-collapse` command.
 * The inference itself (per-pair sigma, population stats, flagged-pair
 * identification) is not in this store's surface — it lives in a separate
 * compute path (out of scope this turn). This keeps the read path simple.
 */

/** Mirrors site-threshold-store's sanitize — site ids can contain characters invalid in filenames. */
function fileNameFor(site: string): string {
  return `${site.replace(/[^a-zA-Z0-9.-]+/g, '_')}.json`;
}

const PERSONA_COLLAPSE_DIR = join(homedir(), '.eq-ce', 'persona-collapse');

/**
 * Returns null (clear "not yet computed" signal) when the file doesn't
 * exist — not a silent default that would let the gate misfire.
 * Caller (the gate use case) decides what fallback behavior is
 * appropriate; the typical fallback is to log + proceed without a warning.
 */
export async function loadPersonaCollapse(site: string): Promise<SitePersonaCollapseVerdict | null> {
  try {
    const raw = await fs.readFile(join(PERSONA_COLLAPSE_DIR, fileNameFor(site)), 'utf-8');
    return JSON.parse(raw) as SitePersonaCollapseVerdict;
  } catch {
    return null;
  }
}

export async function persistPersonaCollapse(verdict: SitePersonaCollapseVerdict): Promise<void> {
  await fs.mkdir(PERSONA_COLLAPSE_DIR, { recursive: true });
  const raw = JSON.stringify(verdict, null, 2) + '\n';
  await fs.writeFile(join(PERSONA_COLLAPSE_DIR, fileNameFor(verdict.site)), raw, { mode: 0o600 });
}

/** Test-only helper — wipes the verdict for a site so test fixtures can re-seed cleanly. */
export async function _deletePersonaCollapse(site: string): Promise<void> {
  await fs.rm(join(PERSONA_COLLAPSE_DIR, fileNameFor(site)), { force: true });
}
