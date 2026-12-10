import { pickBestAttemptIndex, type DraftAttempt } from './pick-best-attempt';
import type { ArticleScore } from './ports/scoring.port';
import type { ThresholdVerdict } from './threshold';
import type { VoiceMatchResult } from '../../persona/domain/voice-match';

function score(overallScore: number): ArticleScore {
  return {
    overallScore,
    categoryScores: { ACCURACY: overallScore, CLARITY_READABILITY: overallScore, STRUCTURE_FLOW: overallScore, SOURCES_EVIDENCE: overallScore, EDITORIAL: overallScore, SEO: overallScore },
    metrics: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    // Hard cadence pass-bar (Ticket 3): tests using this factory all assume
    // a passing pass-bar — they're exercising category/threshold logic, not
    // the cadence gate. The production pipeline through LocalEqScoringAdapter
    // computes this from real metrics.
    passBarResult: { pass: true, failures: [], missingMetrics: [] },
  };
}

function verdict(passes: boolean): ThresholdVerdict {
  return { passes, overallPassed: passes, failedCategories: [] };
}

function voiceMatch(driftStatus: VoiceMatchResult['driftStatus'], distanceSigma: number | null): VoiceMatchResult {
  return { writerSlug: 'test-writer', similarity: 0.97, distanceSigma, driftStatus, topDeviations: [], citationDensityPer100Words: 0 };
}

function attempt(overrides: Partial<DraftAttempt> = {}): DraftAttempt {
  return {
    score: score(90),
    verdict: verdict(true),
    voiceMatch: voiceMatch('ok', 0.5),
    ...overrides,
  };
}

describe('pickBestAttemptIndex', () => {
  it('picks the only attempt when there is just one', () => {
    expect(pickBestAttemptIndex([attempt()])).toBe(0);
  });

  it('a verbatim-plagiarizing attempt loses to a clean attempt even with a higher EQ score', () => {
    const attempts = [
      attempt({ plagiarismPassed: false, score: score(99) }), // copied, but scores highest
      attempt({ plagiarismPassed: true, score: score(85) }), // clean, lower score
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(1);
  });

  it('omitting plagiarismPassed counts as passed (pre-gate callers unaffected)', () => {
    const attempts = [attempt({ score: score(90) }), attempt({ score: score(90) })];
    expect(pickBestAttemptIndex(attempts)).toBe(0); // strict tie → earliest wins
  });

  it('prefers an attempt clearing both gates over one clearing only one, regardless of order', () => {
    const attempts = [
      attempt({ voiceMatch: voiceMatch('flagged', 5) }), // clears EQ only
      attempt(), // clears both
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(1);
  });

  it('real regression case: attempt 2 clears both gates, attempt 3 regresses back to flagged — must pick attempt 2, not the last one', () => {
    const attempts = [
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('flagged', 11.51) }), // original
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('flagged', 2.87) }), // rewrite 1
      attempt({ verdict: verdict(true), voiceMatch: voiceMatch('ok', 0.52) }), // rewrite 2 — clears both
      attempt({ verdict: verdict(true), voiceMatch: voiceMatch('flagged', 2.44) }), // rewrite 3 — regresses on voice
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(2);
  });

  it('when no attempt clears both gates, prefers the lower voice distanceSigma as the tiebreak', () => {
    const attempts = [
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('flagged', 8.61) }),
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('flagged', 3.13) }),
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('flagged', 4.83) }),
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(1);
  });

  it('treats a null distanceSigma as worse than any real number, when gate-clearing is otherwise tied', () => {
    // Both 'flagged' so gatesCleared is equal for both — isolates the sigma tiebreak itself.
    const attempts = [
      attempt({ voiceMatch: voiceMatch('flagged', null) }),
      attempt({ voiceMatch: voiceMatch('flagged', 99) }),
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(1);
  });

  it('falls back to higher overallScore when gates-cleared and voice sigma are tied', () => {
    const attempts = [
      attempt({ score: score(70), voiceMatch: voiceMatch('flagged', 3) }),
      attempt({ score: score(85), voiceMatch: voiceMatch('flagged', 3) }),
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(1);
  });

  it('treats a null verdict (site not calibrated) as clearing the EQ gate', () => {
    const attempts = [
      attempt({ verdict: null, voiceMatch: voiceMatch('ok', 0.1) }),
      attempt({ verdict: verdict(false), voiceMatch: voiceMatch('ok', 0.1) }),
    ];
    expect(pickBestAttemptIndex(attempts)).toBe(0);
  });

  it('throws on an empty list rather than returning a misleading index', () => {
    expect(() => pickBestAttemptIndex([])).toThrow();
  });
});
