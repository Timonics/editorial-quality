import { buildArticleScore, computeCategoryScores, computeOverallScore } from './category-weights';
import type { MetricResult } from './ports/scoring.port';

function m(name: string, category: MetricResult['category'], normalizedScore: number): MetricResult {
  return { name, category, rawValue: 0, normalizedScore };
}

describe('computeCategoryScores', () => {
  it('averages metrics equally within a category by default', () => {
    const metrics = [m('a', 'SOURCES_EVIDENCE', 100), m('b', 'SOURCES_EVIDENCE', 0)];
    expect(computeCategoryScores(metrics).SOURCES_EVIDENCE).toBe(50);
  });

  it('gives readability_grade and flesch_reading_ease combined weight equal to one normal metric', () => {
    // 2 normal-weight metrics (weight 1 each) at 100, plus the dual pair at 0 each (weight 0.5 each).
    // Total weight = 1+1+0.5+0.5 = 3. Weighted sum = 100+100+0+0 = 200. Average = 200/3 ~= 66.67.
    // If the dual pair were NOT down-weighted (weight 1 each), average would be 200/4 = 50 instead.
    const metrics = [
      m('average_sentence_length', 'CLARITY_READABILITY', 100),
      m('passive_voice_ratio', 'CLARITY_READABILITY', 100),
      m('readability_grade', 'CLARITY_READABILITY', 0),
      m('flesch_reading_ease', 'CLARITY_READABILITY', 0),
    ];
    const score = computeCategoryScores(metrics).CLARITY_READABILITY;
    expect(score).toBeCloseTo(66.67, 1);
    expect(score).not.toBeCloseTo(50, 1);
  });

  it('a category with zero metrics scores 0, not NaN', () => {
    const scores = computeCategoryScores([m('x', 'ACCURACY', 100)]);
    expect(scores.SEO).toBe(0);
    expect(Number.isNaN(scores.SEO)).toBe(false);
  });
});

describe('computeOverallScore', () => {
  const categoryScores = {
    ACCURACY: 100,
    CLARITY_READABILITY: 0,
    STRUCTURE_FLOW: 100,
    SOURCES_EVIDENCE: 0,
    EDITORIAL: 100,
    SEO: 0,
  };

  it('is the mean of all 6 categories, regardless of how many metrics each holds', () => {
    expect(computeOverallScore(categoryScores)).toBe(50);
  });

  it('with no weights argument, behaves identically to the equal-weight default (P5 does not change unrecalibrated writers)', () => {
    const withDefault = computeOverallScore(categoryScores, {
      ACCURACY: 1, CLARITY_READABILITY: 1, STRUCTURE_FLOW: 1, SOURCES_EVIDENCE: 1, EDITORIAL: 1, SEO: 1,
    });
    expect(computeOverallScore(categoryScores)).toBe(withDefault);
  });

  it('a higher weight on a category pulls the overall score toward that category\'s own value', () => {
    // ACCURACY=100 weighted 3x vs the other 5 categories at 1x each — should pull well above the plain mean of 50.
    const weighted = computeOverallScore(categoryScores, {
      ACCURACY: 3, CLARITY_READABILITY: 1, STRUCTURE_FLOW: 1, SOURCES_EVIDENCE: 1, EDITORIAL: 1, SEO: 1,
    });
    expect(weighted).toBeGreaterThan(50);
    // (100*3 + 0*1 + 100*1 + 0*1 + 100*1 + 0*1) / (3+1+1+1+1+1) = 500/8 = 62.5
    expect(weighted).toBeCloseTo(62.5, 5);
  });

  it('throws when totalWeight is 0 (all 6 categories weight 0) — Sentinel review: silent 0 was a footgun', () => {
      // Real-world path: a misconfigured ~/.eq-ce/writer-weights/<slug>.json file with hand-edited
      // zero weights. The boundary rejection catches it instead of silently returning 0 (which
      // evaluateThreshold would treat as a perfect zero, failing unpredictably downstream).
      expect(() => computeOverallScore(categoryScores, {
        ACCURACY: 0, CLARITY_READABILITY: 0, STRUCTURE_FLOW: 0, SOURCES_EVIDENCE: 0, EDITORIAL: 0, SEO: 0,
      })).toThrow(/total weight is 0/);
    });
  });

describe('buildArticleScore', () => {
  it('assembles overallScore + categoryScores + the original metrics list', () => {
    // Sentinel review WARN #2 fix: pass an explicit passing passBarResult so
    // the cadence gate isn't defaulted. This test asserts the assemble-and-pass
    // behavior, NOT the default-passBarResult clamping behavior.
    const metrics = [m('numeric_consistency_score', 'ACCURACY', 80)];
    const usage = { inputTokens: 100, outputTokens: 50 };
    const result = buildArticleScore(metrics, usage, undefined, {
      pass: true,
      failures: [],
      missingMetrics: [],
    });
    expect(result.metrics).toBe(metrics);
    expect(result.categoryScores.ACCURACY).toBe(80);
    expect(result.overallScore).toBeCloseTo(80 / 6, 5);
    expect(result.usage).toBe(usage);
  });

  it('Sentinel review WARN #2: passBarResult is REQUIRED (compile-time guarantee)', () => {
    // The previous behavior — optional passBarResult with a default of
    // pass=false (or originally pass=true) — silently disabled the hard
    // gate for any caller that forgot to thread passBarResult through.
    // Now passBarResult is a required parameter, so any caller that
    // forgets gets a TypeScript compile error at the call site. There is
    // no runtime fallback path that can accidentally ship a clean score
    // for a draft that was never cadence-checked.
    //
    // We exercise the runtime guarantee by passing a failing verdict and
    // asserting the clamp + missingMetrics behavior:
    const metrics = [m('numeric_consistency_score', 'ACCURACY', 80)];
    const usage = { inputTokens: 100, outputTokens: 50 };
    const failingVerdict = {
      pass: false,
      failures: [],
      missingMetrics: [
        'paragraph_balance_cv',
        'average_sentence_length',
        'average_paragraph_length',
      ],
    };
    const result = buildArticleScore(metrics, usage, undefined, failingVerdict);
    // pass=false → overallScore clamps to 0 even though the category
    // score is 80/6.
    expect(result.overallScore).toBe(0);
    // missingMetrics is preserved on the result for dashboard display.
    expect(result.passBarResult.missingMetrics.length).toBe(3);
    expect(result.passBarResult.pass).toBe(false);
  });
});
