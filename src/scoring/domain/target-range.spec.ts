import { scoreTargetRange } from './target-range';

describe('scoreTargetRange', () => {
  const range = { hardFloor: 0, targetMin: 10, targetMax: 20, hardCeiling: 30 };

  it('is 0 at or below hardFloor', () => {
    expect(scoreTargetRange(0, range)).toBe(0);
    expect(scoreTargetRange(-5, range)).toBe(0);
  });

  it('is 100 anywhere in [targetMin, targetMax]', () => {
    expect(scoreTargetRange(10, range)).toBe(100);
    expect(scoreTargetRange(15, range)).toBe(100);
    expect(scoreTargetRange(20, range)).toBe(100);
  });

  it('ramps linearly between hardFloor and targetMin', () => {
    expect(scoreTargetRange(5, range)).toBeCloseTo(50, 10); // halfway between 0 and 10
  });

  it('ramps linearly between targetMax and hardCeiling', () => {
    expect(scoreTargetRange(25, range)).toBeCloseTo(50, 10); // halfway between 20 and 30
  });

  it('is 0 at or beyond hardCeiling', () => {
    expect(scoreTargetRange(30, range)).toBe(0);
    expect(scoreTargetRange(50, range)).toBe(0);
  });

  it('hardCeiling: null means the 100 plateau extends upward forever', () => {
    const noceiling = { hardFloor: 0, targetMin: 2, targetMax: 5, hardCeiling: null };
    expect(scoreTargetRange(5, noceiling)).toBe(100);
    expect(scoreTargetRange(1000, noceiling)).toBe(100);
  });

  it('never returns a value outside [0, 100]', () => {
    for (const raw of [-100, -1, 0, 5, 10, 15, 20, 25, 30, 100]) {
      const score = scoreTargetRange(raw, range);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });
});
