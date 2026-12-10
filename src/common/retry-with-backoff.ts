export interface RetryOptions {
  readonly retries: number;
  readonly baseDelayMs: number;
  readonly isRetryable: (error: unknown) => boolean;
  readonly onRetry?: (attempt: number, error: unknown) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryWithBackoff<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= options.retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      const isLastAttempt = attempt === options.retries;
      if (isLastAttempt || !options.isRetryable(error)) {
        throw error;
      }

      options.onRetry?.(attempt + 1, error);

      const backoffMs = options.baseDelayMs * 2 ** attempt;
      const jitterMs = Math.random() * options.baseDelayMs;
      await delay(backoffMs + jitterMs);
    }
  }

  throw lastError;
}
