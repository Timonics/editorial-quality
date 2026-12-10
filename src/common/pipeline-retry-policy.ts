/**
 * Retry-policy knobs for the draft pipeline's never-fail layers:
 *   B1 — per-call retry inside the LLM adapters (createMessage /
 *        createCompletion): EQ_LLM_CALL_TIMEOUT_MS bounds one HTTP call,
 *        EQ_LLM_CALL_RETRY_BASE_DELAY_MS is the backoff base for retryable
 *        failures (429/5xx/network), 2 retries per call.
 *   B2 — step-level restarts in DraftArticleUseCase (draft / score /
 *        revise): EQ_STEP_RESTART_BASE_DELAY_MS, backoff multiplier 4
 *        (5s, then 20s), 2 restarts per step.
 *   B3 — job-level pipeline restarts: EQ_JOB_RETRY_BASE_DELAY_MS,
 *        exponential doubling capped at JOB_RETRY_MAX_BACKOFF_MS (60s),
 *        MAX_JOB_ATTEMPTS attempts per job.
 *
 * Every delay is env-overridable so specs run without real timers. Under
 * jest (NODE_ENV=test) unset knobs collapse to ~1ms; production defaults
 * below apply everywhere else. The call TIMEOUT is the exception — it keeps
 * its real default under test so a mocked slow call can't be cut off.
 */
export const JOB_RETRY_MAX_BACKOFF_MS = 60_000;

function envDelayMs(name: string, productionDefaultMs: number): number {
  const raw = process.env[name];
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  if (process.env.NODE_ENV === 'test') return 1;
  return productionDefaultMs;
}

export function llmCallTimeoutMs(): number {
  const raw = process.env.EQ_LLM_CALL_TIMEOUT_MS;
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 300_000;
}

export function llmCallRetryBaseDelayMs(): number {
  return envDelayMs('EQ_LLM_CALL_RETRY_BASE_DELAY_MS', 2000);
}

export function stepRestartBaseDelayMs(): number {
  return envDelayMs('EQ_STEP_RESTART_BASE_DELAY_MS', 5000);
}

export function jobRetryBaseDelayMs(): number {
  return envDelayMs('EQ_JOB_RETRY_BASE_DELAY_MS', 5000);
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
