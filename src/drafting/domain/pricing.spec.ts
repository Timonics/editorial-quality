import { calculateCost, getAnthropicPricing } from './pricing';

describe('calculateCost', () => {
  it('computes cost as tokens times per-token price', () => {
    const pricing = { inputPricePerToken: 0.000002, outputPricePerToken: 0.00001 };
    const usage = { inputTokens: 1000, outputTokens: 500 };
    // 1000 * 0.000002 + 500 * 0.00001 = 0.002 + 0.005 = 0.007
    expect(calculateCost(usage, pricing)).toBeCloseTo(0.007, 10);
  });

  it('is 0 for 0 tokens', () => {
    const pricing = { inputPricePerToken: 0.000002, outputPricePerToken: 0.00001 };
    expect(calculateCost({ inputTokens: 0, outputTokens: 0 }, pricing)).toBe(0);
  });
});

describe('getAnthropicPricing', () => {
  it('returns real, verified per-token pricing for claude-sonnet-5 ($2/$10 per MTok)', () => {
    const pricing = getAnthropicPricing('claude-sonnet-5');
    expect(pricing).not.toBeNull();
    expect(pricing!.inputPricePerToken).toBeCloseTo(2 / 1_000_000, 12);
    expect(pricing!.outputPricePerToken).toBeCloseTo(10 / 1_000_000, 12);
  });

  it('returns real, verified per-token pricing for claude-opus-5 ($5/$25 per MTok)', () => {
    const pricing = getAnthropicPricing('claude-opus-5');
    expect(pricing).not.toBeNull();
    expect(pricing!.inputPricePerToken).toBeCloseTo(5 / 1_000_000, 12);
    expect(pricing!.outputPricePerToken).toBeCloseTo(25 / 1_000_000, 12);
  });

  it('returns real, verified per-token pricing for claude-haiku-4-5-20251001 ($1/$5 per MTok)', () => {
    const pricing = getAnthropicPricing('claude-haiku-4-5-20251001');
    expect(pricing).not.toBeNull();
    expect(pricing!.inputPricePerToken).toBeCloseTo(1 / 1_000_000, 12);
    expect(pricing!.outputPricePerToken).toBeCloseTo(5 / 1_000_000, 12);
  });

  it('returns null for an unlisted model rather than guessing a number', () => {
    expect(getAnthropicPricing('some-future-unlisted-model')).toBeNull();
  });
});
