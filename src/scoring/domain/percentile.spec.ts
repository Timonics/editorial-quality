import { percentile } from './percentile';

describe('percentile', () => {
  it('returns 0 for an empty array', () => {
    expect(percentile([], 50)).toBe(0);
  });

  it('returns the single value for a 1-element array regardless of p', () => {
    expect(percentile([42], 25)).toBe(42);
    expect(percentile([42], 99)).toBe(42);
  });

  it('the 50th percentile of an odd-length sorted array is the middle value', () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
  });

  it('the 0th percentile is the minimum, the 100th percentile is the maximum', () => {
    const values = [5, 1, 9, 3, 7];
    expect(percentile(values, 0)).toBe(1);
    expect(percentile(values, 100)).toBe(9);
  });

  it('interpolates between ranks for a percentile that falls between two values', () => {
    // [10,20,30,40], 25th percentile: rank = 0.25*3 = 0.75 -> interpolate between index 0 (10) and 1 (20)
    expect(percentile([10, 20, 30, 40], 25)).toBeCloseTo(17.5, 5);
  });

  it('does not mutate the input array', () => {
    const values = [3, 1, 2];
    percentile(values, 50);
    expect(values).toEqual([3, 1, 2]);
  });
});
