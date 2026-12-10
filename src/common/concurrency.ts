/**
 * Maps over items with a bounded number of in-flight promises at
 * once — plain Promise.all has no concurrency cap, which is fine for
 * a handful of calls but genuinely dangerous for anything that fans
 * out to dozens+ of real LLM API calls (guaranteed to trip free-tier
 * rate limits, and bad practice against a paid one too).
 */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
