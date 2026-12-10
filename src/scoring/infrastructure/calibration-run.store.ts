import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { CalibrationLogEntry, CalibrationRun } from '../domain/calibration-run';
import type { SiteThreshold } from '../domain/threshold';

/** Keep at most this many finished runs + this many live runs addressable. */
const KEEP_LAST = 20;
/** Log cap per run — scoring ~80 articles each logs a line; bound the memory. */
const MAX_LOG_ENTRIES = 500;

/**
 * In-memory store of threshold-calibration runs (see CalibrationRun's doc
 * comment for why in-memory is acceptable here). Mutations return the same
 * run object the GraphQL layer serializes on the next poll — the NestJS
 * process is the only writer, so no copy-on-read is needed.
 */
@Injectable()
export class CalibrationRunStore {
  private readonly runs = new Map<string, CalibrationRun>();

  create(site: string, clientKey: string | null): CalibrationRun {
    const run: CalibrationRun = {
      runId: randomUUID(),
      site,
      clientKey,
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      totalArticles: 0,
      processedArticles: 0,
      failedArticles: 0,
      log: [],
      threshold: null,
      error: null,
    };
    this.runs.set(run.runId, run);
    this.trim();
    return run;
  }

  get(runId: string): CalibrationRun | null {
    return this.runs.get(runId) ?? null;
  }

  /** Newest first, optionally filtered by site. */
  listRecent(site?: string): CalibrationRun[] {
    return [...this.runs.values()]
      .filter((r) => !site || r.site === site)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, KEEP_LAST);
  }

  log(runId: string, level: CalibrationLogEntry['level'], message: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.log.push({ at: new Date().toISOString(), level, message });
    if (run.log.length > MAX_LOG_ENTRIES) {
      run.log.splice(0, run.log.length - MAX_LOG_ENTRIES);
    }
  }

  setTotal(runId: string, total: number): void {
    const run = this.runs.get(runId);
    if (run) run.totalArticles = total;
  }

  markProcessed(runId: string, ok: boolean): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.processedArticles += 1;
    if (!ok) run.failedArticles += 1;
  }

  complete(runId: string, threshold: SiteThreshold): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.status = 'COMPLETED';
    run.finishedAt = new Date().toISOString();
    run.threshold = threshold;
  }

  fail(runId: string, error: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.status = 'FAILED';
    run.finishedAt = new Date().toISOString();
    run.error = error;
  }

  /** Bound the map: drop the oldest finished runs beyond KEEP_LAST. */
  private trim(): void {
    if (this.runs.size <= KEEP_LAST) return;
    const finished = [...this.runs.values()]
      .filter((r) => r.status !== 'RUNNING')
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const run of finished.slice(0, this.runs.size - KEEP_LAST)) {
      this.runs.delete(run.runId);
    }
  }
}
