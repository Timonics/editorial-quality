import type { SiteThreshold } from './threshold';

export type CalibrationRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface CalibrationLogEntry {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

/**
 * One threshold-calibration run, tracked so the dashboard can poll progress
 * and show the live log instead of staring at a slow synchronous mutation.
 * Single-process, in-memory — calibration is an operator action that takes
 * minutes, and this deployment is single-replica (same assumption as
 * ClientSettings' cache); a restart loses live runs, which the UI surfaces
 * as "not found".
 */
export interface CalibrationRun {
  runId: string;
  site: string;
  /** The EQ client the run resolved (by clientKey arg or site domain), if any. */
  clientKey: string | null;
  status: CalibrationRunStatus;
  startedAt: string;
  finishedAt: string | null;
  totalArticles: number;
  processedArticles: number;
  failedArticles: number;
  log: CalibrationLogEntry[];
  threshold: SiteThreshold | null;
  error: string | null;
}

/**
 * Progress sink for CalibrateSiteThresholdUseCase. The started-run path
 * (startSiteThresholdCalibration) feeds a CalibrationRunStore; the legacy
 * synchronous path passes nothing. All methods optional so a bare `{}`
 * (or a partial) is a valid no-op reporter.
 */
export interface CalibrationProgress {
  log?(level: CalibrationLogEntry['level'], message: string): void;
  articleTotal?(total: number): void;
  articleProcessed?(info: { processed: number; total: number; uuid: string; title: string | null; ok: boolean }): void;
}
