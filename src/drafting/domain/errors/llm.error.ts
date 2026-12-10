/** Shared across every LlmPort implementation — pass the env var this specific adapter needs. */
export class LlmNotConfiguredError extends Error {
  constructor(envVarName: string) {
    super(`${envVarName} is not configured.`);
    this.name = 'LlmNotConfiguredError';
  }
}

export interface LlmErrorOptions {
  /** HTTP status of the underlying provider error, when one exists. */
  readonly statusCode?: number;
  /**
   * Whether a FRESH call / step attempt can plausibly succeed after this
   * error. Call-level retry (retryWithBackoff in the adapters) only retries
   * errors classified retryable; the job-level loop in
   * DraftArticleUseCase uses the same flag to decide how loudly to report a
   * restart. Undefined means "not classified" — treated as retryable by the
   * job loop (transient-by-default), but NOT retried at call level.
   */
  readonly retryable?: boolean;
}

export class LlmError extends Error {
  readonly statusCode?: number;
  readonly retryable?: boolean;

  constructor(message: string, readonly cause?: unknown, options?: LlmErrorOptions) {
    super(message);
    this.name = 'LlmError';
    this.statusCode = options?.statusCode;
    this.retryable = options?.retryable;
  }
}

/** Thrown at DI-construction time by DraftingModule's LLM_PORT factory if LLM_PROVIDER names an adapter that isn't registered. */
export class UnsupportedLlmProviderError extends Error {
  constructor(provider: string) {
    super(`LLM_PROVIDER "${provider}" has no registered adapter — see drafting.module.ts's LLM_PORT factory.`);
    this.name = 'UnsupportedLlmProviderError';
  }
}
