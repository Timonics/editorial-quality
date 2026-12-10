/**
 * Cross-job regression log — the operator's fleet-level view of drafting
 * outcomes, as opposed to the per-article ship manifest.
 *
 * Every terminal job transition (COMPLETED and FAILED) appends ONE JSON
 * line to `<workspace>/regressions.jsonl` (workspace convention mirrors
 * ship-manifest.ts: default `~/.eq-ce`, injectable path for tests). One
 * line per job, newest at the bottom, so:
 *
 *   - operators can `tail` / grep one file to answer "are we shipping
 *     cleaner drafts this week" instead of opening every manifest;
 *   - recurring failure classes surface by counting warning classes and
 *     holds across jobs (`jq` or any JSONL tooling);
 *   - future pipeline steps get a cheap cross-job signal (e.g. "this site
 *     fails SOURCES_EVIDENCE in 8 of its last 10 jobs") without a DB.
 *
 * Entries are REDUCED on purpose: no body, no sources list, no warning
 * prose — only verdicts, stable warning CLASS tokens (classifyWarnings),
 * holds, scores, and usage. Reviewing prose stays in the ship manifest.
 *
 * A log write failure must NEVER fail the draft job — the use case wraps
 * the append exactly like the manifest write: log and continue.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';
import type { DraftJob } from '../infrastructure/draft-job.store';

export const REGRESSION_LOG_HOME = join(homedir(), '.eq-ce', 'regressions.jsonl');

/** One per-job outcome line. All fields null-tolerant so FAILED jobs fit too. */
export interface RegressionEntry {
  readonly jobId: string;
  readonly status: DraftJobStatus;
  readonly site: string | null;
  readonly writerSlug: string | null;
  /** Topic truncated — briefs are huge and the tail rarely identifies a job. */
  readonly topic: string | null;
  readonly completedAt: string | null;
  readonly eqScore: number | null;
  readonly rewriteCount: number;
  readonly voiceDrift: string | null;
  readonly plagiarismPassed: boolean | null;
  readonly plagiarismSpans: number | null;
  /** Stable machine tokens, not prose — see classifyWarnings. */
  readonly warningClasses: readonly string[];
  /** Deterministic ship-stopper flags (research-collapse, plagiarism-fail, …). */
  readonly holds: readonly string[];
  readonly sourceCount: number;
  readonly usage: { inputTokens: number; outputTokens: number };
}

/**
 * Reduces the free-text job warning to stable class tokens. Matching is by
 * the warning's own marker phrases — each producer in the use case names
 * its warning distinctly — so a token's meaning survives rewording of the
 * surrounding prose as long as the marker is kept. Unknown warnings map to
 * 'other' rather than being dropped, so new warning kinds still show up in
 * the log.
 */
export function classifyWarnings(warning: string | null): string[] {
  if (!warning) return [];
  const classes = new Set<string>();
  const has = (marker: string): boolean => warning.includes(marker);
  if (has('RESEARCH COLLAPSED')) classes.add('research-collapse');
  if (has('PLAGIARISM FAIL')) classes.add('plagiarism-fail');
  if (has('SPAN REPAIR INCOMPLETE')) classes.add('repair-incomplete');
  if (has('claim ledger missing')) classes.add('ledger-missing');
  if (has('claim ledger failed validation')) classes.add('ledger-validation-failed');
  if (has('tool budget exhausted')) classes.add('tool-budget-exhausted');
  if (has('Insights unavailable')) classes.add('insights-unavailable');
  if (has('Grounding check')) classes.add('grounding');
  if (has('Repetition check')) classes.add('repetition');
  if (has('Consistency check')) classes.add('consistency');
  if (has('Structural tells')) classes.add('structural-tells');
  if (has('Fact-check pass')) classes.add('fact-check');
  if (has('Brief compliance')) classes.add('brief-compliance');
  if (has('budget cap')) classes.add('budget-stop');
  if (has('unresolved claim')) classes.add('unresolved-claims');
  if (has('Still failing')) classes.add('eq-or-voice-fail');
  if (classes.size === 0) classes.add('other');
  return [...classes];
}

export function buildRegressionEntry(job: DraftJob): RegressionEntry {
  return {
    jobId: job.jobId,
    status: job.status,
    site: job.site,
    writerSlug: job.writerSlug,
    topic: job.topic ? job.topic.slice(0, 120) : null,
    completedAt: job.completedAt,
    eqScore: job.score?.overallScore ?? null,
    rewriteCount: job.rewriteCount,
    voiceDrift: job.voiceMatch?.driftStatus ?? null,
    plagiarismPassed: job.plagiarism?.passed ?? null,
    plagiarismSpans: job.plagiarism?.spans ?? null,
    warningClasses: classifyWarnings(job.warning),
    holds: [...job.holds],
    sourceCount: job.sources.length,
    usage: { inputTokens: job.usage.inputTokens, outputTokens: job.usage.outputTokens },
  };
}

/** Appends one entry as a single JSON line. Returns the file path, or null on failure. */
export async function appendRegressionEntry(
  entry: RegressionEntry,
  logPath: string = REGRESSION_LOG_HOME,
): Promise<string | null> {
  try {
    await mkdir(dirname(logPath), { recursive: true });
    await appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
    return logPath;
  } catch {
    return null;
  }
}

/**
 * Reads the log, NEWEST FIRST. Malformed lines are skipped (the log must
 * be append-only and tolerant of a hand-edited or partially written file).
 * Returns an empty array when the file doesn't exist yet.
 */
export async function readRegressionLog(
  logPath: string = REGRESSION_LOG_HOME,
  limit = 100,
): Promise<RegressionEntry[]> {
  let text: string;
  try {
    text = await readFile(logPath, 'utf8');
  } catch {
    return [];
  }
  const entries: RegressionEntry[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as RegressionEntry);
    } catch {
      continue; // skip malformed line
    }
  }
  return entries.reverse().slice(0, limit);
}
