import { mapWithConcurrency } from './concurrency';

describe('mapWithConcurrency', () => {
  it('produces results in the same order as the input, regardless of completion order', async () => {
    const delays = [30, 10, 20, 5];
    const results = await mapWithConcurrency(delays, 2, (d) => new Promise<number>((resolve) => setTimeout(() => resolve(d), d)));
    expect(results).toEqual(delays);
  });

  it('never runs more than `limit` items concurrently', async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);
    await mapWithConcurrency(items, 3, async (i) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return i;
    });
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it('processes every item exactly once', async () => {
    const seen: number[] = [];
    await mapWithConcurrency([1, 2, 3, 4, 5], 2, (i) => {
      seen.push(i);
      return Promise.resolve(i);
    });
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('handles an empty array without hanging', async () => {
    const results = await mapWithConcurrency([], 5, (i) => Promise.resolve(i));
    expect(results).toEqual([]);
  });

  it('propagates a rejection from fn', async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, (i) => {
        if (i === 2) return Promise.reject(new Error('boom'));
        return Promise.resolve(i);
      }),
    ).rejects.toThrow('boom');
  });
});
