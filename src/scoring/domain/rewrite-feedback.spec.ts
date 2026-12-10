import { buildRewriteFeedback } from './rewrite-feedback';
import { evaluateThreshold } from './threshold';
import type { SiteThreshold } from './threshold';
import type { ArticleScore } from './ports/scoring.port';
import type { VoiceMatchResult } from '../../persona/domain/voice-match';

const threshold: SiteThreshold = {
  site: 'pilot.example',
  overallThreshold: 80,
  categoryFloors: {
    ACCURACY: 70,
    CLARITY_READABILITY: 70,
    STRUCTURE_FLOW: 70,
    SOURCES_EVIDENCE: 70,
    EDITORIAL: 70,
    SEO: 70,
  },
  sampleSize: 50,
  calibratedAt: '2026-08-14T00:00:00.000Z',
};

function score(categoryScores: ArticleScore['categoryScores'], metrics: ArticleScore['metrics']): ArticleScore {
  const overallScore = Object.values(categoryScores).reduce((a, b) => a + b, 0) / 6;
  return {
    overallScore,
    categoryScores,
    metrics,
    usage: { inputTokens: 0, outputTokens: 0 },
    // Hard cadence pass-bar (Ticket 3): tests using this factory all assume
    // a passing pass-bar — they're exercising rewrite-feedback logic, not
    // the cadence gate. The production pipeline through LocalEqScoringAdapter
    // computes this from real metrics.
    passBarResult: { pass: true, failures: [], missingMetrics: [] },
  };
}

describe('buildRewriteFeedback', () => {
  it('names the failed category, its score vs floor, and its weakest metrics with real numbers', () => {
    const s = score(
      { ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 40, EDITORIAL: 90, SEO: 90 },
      [
        { name: 'source_count_score', category: 'SOURCES_EVIDENCE', rawValue: 0, normalizedScore: 0 },
        { name: 'quote_count_score', category: 'SOURCES_EVIDENCE', rawValue: 1, normalizedScore: 50 },
        { name: 'unsupported_statistic_penalty', category: 'SOURCES_EVIDENCE', rawValue: 70, normalizedScore: 70 },
      ],
    );
    const verdict = evaluateThreshold(s, threshold);
    const feedback = buildRewriteFeedback(s, verdict, threshold);

    expect(feedback).toContain('SOURCES_EVIDENCE scored 40.0/100, below the required floor of 70.0');
    expect(feedback).toContain('source_count_score: scored 0.0/100 (raw value 0.00)');
    // Only the 2 weakest metrics should be named, not the strongest one in that category.
    expect(feedback).not.toContain('unsupported_statistic_penalty');
  });

  it('mentions the overall score only when it actually failed', () => {
    const passingOverall = score(
      { ACCURACY: 95, CLARITY_READABILITY: 95, STRUCTURE_FLOW: 95, SOURCES_EVIDENCE: 40, EDITORIAL: 95, SEO: 95 },
      [{ name: 'source_count_score', category: 'SOURCES_EVIDENCE', rawValue: 0, normalizedScore: 40 }],
    );
    const verdict = evaluateThreshold(passingOverall, threshold);
    expect(verdict.overallPassed).toBe(true);
    const feedback = buildRewriteFeedback(passingOverall, verdict, threshold);
    expect(feedback).not.toContain('Overall score');
  });

  it('lists multiple failed categories, each with their own metrics', () => {
    const s = score(
      { ACCURACY: 30, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 30, EDITORIAL: 90, SEO: 90 },
      [
        { name: 'numeric_consistency_score', category: 'ACCURACY', rawValue: 30, normalizedScore: 30 },
        { name: 'source_count_score', category: 'SOURCES_EVIDENCE', rawValue: 0, normalizedScore: 30 },
      ],
    );
    const verdict = evaluateThreshold(s, threshold);
    const feedback = buildRewriteFeedback(s, verdict, threshold);
    expect(feedback).toContain('ACCURACY scored 30.0/100');
    expect(feedback).toContain('SOURCES_EVIDENCE scored 30.0/100');
  });

  function flaggedVoiceMatch(overrides: Partial<VoiceMatchResult> = {}): VoiceMatchResult {
    return {
      writerSlug: 'test-writer',
      similarity: 0.937,
      distanceSigma: 2.8,
      driftStatus: 'flagged',
      topDeviations: [
        { feature: 'meanParagraphLength', draftValue: 0.318, writerMean: 0.122, sigma: 12.96 },
        { feature: 'emDashDensity', draftValue: 0.211, writerMean: 0.015, sigma: 4.43 },
        { feature: 'sentenceStarterVariety', draftValue: 0.978, writerMean: 0.991, sigma: -2.42 },
        { feature: 'questionDensity', draftValue: 0.105, writerMean: 0.035, sigma: 2.02 },
        { feature: 'hedgingDensity', draftValue: 0.09, writerMean: 0.02, sigma: 1.8 },
        { feature: 'superlativeDensity', draftValue: 0.08, writerMean: 0.03, sigma: 1.1 },
      ],
      citationDensityPer100Words: 1.2,
      ...overrides,
    };
  }

  const passingScore = score({ ACCURACY: 95, CLARITY_READABILITY: 95, STRUCTURE_FLOW: 95, SOURCES_EVIDENCE: 95, EDITORIAL: 95, SEO: 95 }, []);

  it('appends real voice-drift feedback (named features, real numbers) when driftStatus is flagged, even if the EQ verdict otherwise passes', () => {
    const verdict = evaluateThreshold(passingScore, threshold);
    expect(verdict.passes).toBe(true);
    const feedback = buildRewriteFeedback(passingScore, verdict, threshold, flaggedVoiceMatch());

    expect(feedback).toContain('Voice drift flagged');
    expect(feedback).toContain('2.80 standard deviations');
    // meanParagraphLength has a known real-world scale (÷200) — reported in plain words-per-paragraph, not a bare decimal.
    expect(feedback).toContain('meanParagraphLength: this draft averages 63.6 words per paragraph; your own typical average is 24.4 words per paragraph (12.96 sigma off) — write shorter/tighter to close the gap.');
    // A feature with no known real-world scale still falls back to the raw-decimal format.
    expect(feedback).toContain('emDashDensity: this draft is 0.211, your own typical average is 0.015 (4.43 sigma off)');
    // Top 5 of 6 should be named now (raised from 3) — questionDensity (#4) included, superlativeDensity (#6, weakest) excluded.
    expect(feedback).toContain('questionDensity');
    expect(feedback).toContain('hedgingDensity');
    expect(feedback).not.toContain('superlativeDensity');
  });

  it('says nothing about voice drift when driftStatus is ok', () => {
    const verdict = evaluateThreshold(passingScore, threshold);
    const feedback = buildRewriteFeedback(passingScore, verdict, threshold, flaggedVoiceMatch({ driftStatus: 'ok' }));
    expect(feedback).not.toContain('Voice drift');
  });

  it('says nothing about voice drift when voiceMatch is omitted entirely', () => {
    const verdict = evaluateThreshold(passingScore, threshold);
    const feedback = buildRewriteFeedback(passingScore, verdict, threshold);
    expect(feedback).not.toContain('Voice drift');
  });

  it('combines real EQ-score feedback and real voice-drift feedback in one message when both are failing', () => {
    const s = score(
      { ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 40, EDITORIAL: 90, SEO: 90 },
      [{ name: 'source_count_score', category: 'SOURCES_EVIDENCE', rawValue: 0, normalizedScore: 0 }],
    );
    const verdict = evaluateThreshold(s, threshold);
    const feedback = buildRewriteFeedback(s, verdict, threshold, flaggedVoiceMatch());
    expect(feedback).toContain('SOURCES_EVIDENCE scored 40.0/100');
    expect(feedback).toContain('Voice drift flagged');
  });

  it('produces real voice-drift feedback with verdict/threshold both null — a site with no calibrated threshold yet must still be able to rewrite on drift alone', () => {
    const feedback = buildRewriteFeedback(passingScore, null, null, flaggedVoiceMatch());
    expect(feedback).toContain('Voice drift flagged');
    expect(feedback).not.toContain('scored'); // no EQ-category lines without a real threshold to compare against
  });

  it('returns an empty string when verdict/threshold are null and drift is not flagged — nothing to say', () => {
      const feedback = buildRewriteFeedback(passingScore, null, null, flaggedVoiceMatch({ driftStatus: 'ok' }));
      expect(feedback).toBe('');
    });

    describe('cadence pass-bar feedback (Ticket 5)', () => {
      it('omits pass-bar feedback entirely when the bar passes', () => {
        // passingScore is constructed with the default (passing) pass-bar.
        const feedback = buildRewriteFeedback(passingScore, null, null);
        expect(feedback).not.toContain('Cadence pass-bar');
        expect(feedback).not.toContain('FAILED');
      });

      it('emits a Cadence pass-bar FAILED section listing every failure with its specific reason', () => {
        const s = score(
          { ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 90, EDITORIAL: 90, SEO: 90 },
          [],
        );
        const failed: ArticleScore['passBarResult'] = {
          pass: false,
          failures: [
            {
              metric: 'paragraph_balance_cv',
              reason: 'Paragraph lengths are too uniform (CV = 0.05, target [0.3, 0.7]). Vary them.',
              observedValue: 0.05,
            },
            {
              metric: 'average_sentence_length',
              reason: 'Sentences are too long on average (32.5 words, target [12, 20]). Break them up.',
              observedValue: 32.5,
            },
          ],
          missingMetrics: [],
        };
        const failedScore: ArticleScore = { ...s, passBarResult: failed };
        const feedback = buildRewriteFeedback(failedScore, null, null);

        expect(feedback).toContain('Cadence pass-bar FAILED');
        expect(feedback).toContain('2 rules violated');
        expect(feedback).toContain('Paragraph lengths are too uniform');
        expect(feedback).toContain('Sentences are too long on average');
        expect(feedback).toContain('CV = 0.05, target [0.3, 0.7]');
        expect(feedback).toContain('32.5 words, target [12, 20]');
      });

      it('singularizes "1 rule" vs pluralizes "N rules" in the header', () => {
        const s = score({ ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 90, EDITORIAL: 90, SEO: 90 }, []);
        const single: ArticleScore = {
          ...s,
          passBarResult: {
            pass: false,
            failures: [{
              metric: 'paragraph_balance_cv',
              reason: 'too uniform',
              observedValue: 0.05,
            }], missingMetrics: [],
          },
        };
        const feedback = buildRewriteFeedback(single, null, null);
        expect(feedback).toContain('1 rule violated');
        expect(feedback).not.toContain('1 rules violated');
      });

      it('emits pass-bar feedback BEFORE EQ-score feedback so the model sees the hard rule first', () => {
        const s = score({ ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 40, EDITORIAL: 90, SEO: 90 }, []);
        const failed: ArticleScore = {
          ...s,
          passBarResult: {
            pass: false,
            failures: [{
              metric: 'paragraph_balance_cv',
              reason: 'too uniform',
              observedValue: 0.05,
            }], missingMetrics: [],
          },
        };
        const verdict = evaluateThreshold(failed, threshold);
        const feedback = buildRewriteFeedback(failed, verdict, threshold);

        const passBarIdx = feedback.indexOf('Cadence pass-bar');
        const eqIdx = feedback.indexOf('SOURCES_EVIDENCE scored');
        expect(passBarIdx).toBeGreaterThan(-1);
        expect(eqIdx).toBeGreaterThan(-1);
        expect(passBarIdx).toBeLessThan(eqIdx);
      });
    });
  });

  // ZIN-5217: editor-submitted feedback flowing into the rewrite-loop string.
  // The editor guidance must (a) appear when provided, (b) NOT appear when
  // omitted, (c) come AFTER auto-detected sections when both are present, and
  // (d) carry the explicit priority statement that says "follow the editor
  // over the auto-detector" — that's the load-bearing piece.
  describe('editor guidance section (ZIN-5217)', () => {
    const passingScore = score(
      { ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 90, EDITORIAL: 90, SEO: 90 },
      [],
    );

    it('omits the section entirely when no editorGuidance is passed', () => {
      const verdict = evaluateThreshold(passingScore, threshold);
      const feedback = buildRewriteFeedback(passingScore, verdict, threshold);
      expect(feedback).not.toContain('EDITOR GUIDANCE');
      expect(feedback).not.toContain('FOLLOW THE EDITOR');
    });

    it('emits the section with flagged categories when guidance is provided', () => {
      const verdict = evaluateThreshold(passingScore, threshold);
      const feedback = buildRewriteFeedback(passingScore, verdict, threshold, undefined, {
        flaggedCategories: ['tone', 'structure'],
        voiceVerdict: 'fail',
      });

      expect(feedback).toContain("EDITOR GUIDANCE (from the editor's review of the previous draft):");
      expect(feedback).toContain('Flagged categories: tone, structure');
      expect(feedback).toContain('Voice verdict: fail');
      expect(feedback).toContain("FOLLOW THE EDITOR'S");
      expect(feedback).toContain('GUIDANCE — the human review supersedes');
    });

    it("includes the editor's note when provided", () => {
      const verdict = evaluateThreshold(passingScore, threshold);
      const feedback = buildRewriteFeedback(passingScore, verdict, threshold, undefined, {
        flaggedCategories: ['tone'],
        voiceVerdict: 'fail',
        note: 'Lead with something punchier, not a generic definition.',
      });

      expect(feedback).toContain("Editor's note: Lead with something punchier, not a generic definition.");
    });

    it('renders the placeholder when no categories are flagged', () => {
      const verdict = evaluateThreshold(passingScore, threshold);
      const feedback = buildRewriteFeedback(passingScore, verdict, threshold, undefined, {
        flaggedCategories: [],
        voiceVerdict: 'pass',
      });

      expect(feedback).toContain('Flagged categories: (none flagged)');
      expect(feedback).toContain('Voice verdict: pass');
    });

    it('appears AFTER auto-detected sections when both are present', () => {
      // Build a score that fails the threshold so there's a real EQ section.
      const failed = score(
        { ACCURACY: 90, CLARITY_READABILITY: 90, STRUCTURE_FLOW: 90, SOURCES_EVIDENCE: 40, EDITORIAL: 90, SEO: 90 },
        [
          { name: 'source_count_score', category: 'SOURCES_EVIDENCE', rawValue: 0, normalizedScore: 0 },
          { name: 'quote_count_score', category: 'SOURCES_EVIDENCE', rawValue: 1, normalizedScore: 50 },
          { name: 'unsupported_statistic_penalty', category: 'SOURCES_EVIDENCE', rawValue: 70, normalizedScore: 70 },
        ],
      );
      const verdict = evaluateThreshold(failed, threshold);
      const feedback = buildRewriteFeedback(failed, verdict, threshold, undefined, {
        flaggedCategories: ['tone'],
        voiceVerdict: 'fail',
        note: 'Try a different angle.',
      });

      const eqIdx = feedback.indexOf('SOURCES_EVIDENCE scored');
      const editorIdx = feedback.indexOf('EDITOR GUIDANCE');
      expect(eqIdx).toBeGreaterThan(-1);
      expect(editorIdx).toBeGreaterThan(-1);
      expect(editorIdx).toBeGreaterThan(eqIdx);
    });
  });
