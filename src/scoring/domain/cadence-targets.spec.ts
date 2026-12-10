import { bandAround } from './cadence-targets';
import { computePassBar, rangeFor } from './mechanical-metrics';
import type { MetricResult } from './ports/scoring.port';

describe('bandAround', () => {
  it('is null with too few articles to know the writer\'s spread', () => {
    expect(bandAround([30, 28, 32, 31], 10)).toBeNull();
  });

  it('centres on the writer\'s average with room for their own variation', () => {
    const band = bandAround([20, 30, 40, 25, 35, 30], 10)!;
    expect(band.mean).toBeCloseTo(30);
    expect(band.min).toBeLessThan(22);
    expect(band.max).toBeGreaterThan(38);
  });

  it('never makes the band narrower than a quarter of the average each side', () => {
    const band = bandAround([30, 30, 30, 30, 30], 10)!;
    expect(band.min).toBeCloseTo(22.5);
    expect(band.max).toBeCloseTo(37.5);
  });

  it('respects the floor', () => {
    expect(bandAround([12, 12, 12, 12, 12], 10)!.min).toBe(10);
  });
});

describe('writer cadence in the scoring ranges', () => {
  const cadence = { sentence: { min: 9, max: 19, mean: 14 }, paragraph: { min: 15, max: 45, mean: 30 } };
  const metric = (name: string, rawValue: number): MetricResult => ({ name, category: 'CLARITY_READABILITY', rawValue, normalizedScore: 100 });
  const metrics = [
    metric('paragraph_balance_cv', 0.5),
    metric('average_sentence_length', 14),
    metric('average_paragraph_length', 30),
    metric('em_dash_density', 0),
  ];

  it('keeps the fixed bands when no cadence is given', () => {
    expect(rangeFor('average_paragraph_length')).toMatchObject({ targetMin: 40, targetMax: 80 });
    expect(computePassBar(metrics).failures.map((f) => f.metric)).toEqual(['average_paragraph_length']);
  });

  it('uses the writer\'s own bands for sentence and paragraph length only', () => {
    expect(rangeFor('average_paragraph_length', cadence)).toMatchObject({ targetMin: 15, targetMax: 45 });
    expect(rangeFor('average_sentence_length', cadence)).toMatchObject({ targetMin: 9, targetMax: 19 });
    expect(rangeFor('paragraph_balance_cv', cadence)).toEqual(rangeFor('paragraph_balance_cv'));
    expect(computePassBar(metrics, cadence).pass).toBe(true);
  });

  it('still fails a paragraph length outside the writer\'s own band', () => {
    const long = metrics.map((m) => (m.name === 'average_paragraph_length' ? { ...m, rawValue: 70 } : m));
    expect(computePassBar(long, cadence).failures[0]?.reason).toMatch(/too long.*target \[15, 45\]/);
  });
});
