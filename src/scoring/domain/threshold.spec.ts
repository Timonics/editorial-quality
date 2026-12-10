import { evaluateThreshold } from './threshold';
import type { SiteThreshold } from './threshold';
import type { ArticleScore } from './ports/scoring.port';

function score(overallScore: number, overrides: Partial<ArticleScore['categoryScores']> = {}): ArticleScore {
  return {
    overallScore,
    categoryScores: {
      ACCURACY: 80,
      CLARITY_READABILITY: 80,
      STRUCTURE_FLOW: 80,
      SOURCES_EVIDENCE: 80,
      EDITORIAL: 80,
      SEO: 80,
      ...overrides,
    },
    metrics: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    // Hard cadence pass-bar (Ticket 3): tests using this factory all assume
    // a passing pass-bar — they're exercising category/threshold logic, not
    // the cadence gate. The production pipeline through LocalEqScoringAdapter
    // computes this from real metrics.
    passBarResult: { pass: true, failures: [], missingMetrics: [] },
  };
}

const threshold: SiteThreshold = {
  site: 'pilot.example',
  overallThreshold: 70,
  categoryFloors: {
    ACCURACY: 60,
    CLARITY_READABILITY: 60,
    STRUCTURE_FLOW: 60,
    SOURCES_EVIDENCE: 60,
    EDITORIAL: 60,
    SEO: 60,
  },
  sampleSize: 50,
  calibratedAt: '2026-08-14T00:00:00.000Z',
};

describe('evaluateThreshold', () => {
  it('passes when overall and every category clear their bar', () => {
    const verdict = evaluateThreshold(score(80), threshold);
    expect(verdict.passes).toBe(true);
    expect(verdict.failedCategories).toEqual([]);
    expect(verdict.overallPassed).toBe(true);
  });

  it('fails on overall even if every category individually passes (should not happen in practice, but the gate checks both independently)', () => {
    const verdict = evaluateThreshold(score(65), threshold);
    expect(verdict.overallPassed).toBe(false);
    expect(verdict.passes).toBe(false);
  });

  it('catches a category hidden by a strong overall average — the exact gap this two-part gate exists for', () => {
    // Overall is a healthy 78 (other categories pull it up) but SOURCES_EVIDENCE alone is 20, way below its floor.
    const categoryScores = { ACCURACY: 95, CLARITY_READABILITY: 95, STRUCTURE_FLOW: 95, SOURCES_EVIDENCE: 20, EDITORIAL: 95, SEO: 90 };
    const overall = Object.values(categoryScores).reduce((a, b) => a + b, 0) / 6;
    const verdict = evaluateThreshold(score(overall, categoryScores), threshold);
    expect(verdict.overallPassed).toBe(true); // overall alone would have passed
    expect(verdict.failedCategories).toEqual(['SOURCES_EVIDENCE']);
    expect(verdict.passes).toBe(false); // but the category floor catches it
  });

  it('lists every failed category, not just the first', () => {
    const categoryScores = { ACCURACY: 30, CLARITY_READABILITY: 80, STRUCTURE_FLOW: 80, SOURCES_EVIDENCE: 30, EDITORIAL: 80, SEO: 80 };
    const verdict = evaluateThreshold(score(50, categoryScores), threshold);
    expect(verdict.failedCategories.sort()).toEqual(['ACCURACY', 'SOURCES_EVIDENCE'].sort());
  });
});