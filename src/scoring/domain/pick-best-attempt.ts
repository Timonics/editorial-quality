import type { ArticleScore } from './ports/scoring.port';
import type { ThresholdVerdict } from './threshold';
import type { VoiceMatchResult } from '../../persona/domain/voice-match';

export interface DraftAttempt {
  readonly score: ArticleScore;
  readonly verdict: ThresholdVerdict | null;
  readonly voiceMatch: VoiceMatchResult;
  /**
   * Whether the attempt passed the verbatim-plagiarism gate
   * (plagiarism-check.ts). Omitted/undefined counts as passed — the
   * gate only exists on the draft pipeline path, and callers that
   * predate it must not be treated as plagiarists by default. An
   * attempt that failed plagiarism ranks BELOW any clean attempt
   * regardless of EQ score or voice fit: copied text ships never, so a
   * copied attempt can never be "best".
   */
  readonly plagiarismPassed?: boolean;
}

/**
 * Picks the best attempt from a rewrite loop, not just the last one.
 * Real data (2026-08-21) showed the loop can regress on its final
 * attempt — fixing the EQ threshold at the expense of voice fit, or
 * vice versa — and, with a hard MAX_REWRITES cap, simply stop there.
 * "Completing with the best attempt so far" was already the documented
 * intent in DraftArticleUseCase.run's comments; this is what actually
 * implements it, rather than blindly returning whatever the last
 * iteration happened to produce.
 *
 * Ranked by, in order:
 *  0. Plagiarism gate: a verbatim-copying attempt always loses to a
 *     clean one, regardless of everything below. (Field optional —
 *     absent means passed.)
 *  1. How many of the two gates it clears — both > one > neither. An
 *     attempt passing everything always beats one that doesn't,
 *     regardless of margins on either axis.
 *  2. Lower voice distanceSigma (null — insufficient writer history —
 *     treated as worst, never preferred over a real number). Voice is
 *     the tiebreak axis because it's the one repeatedly observed
 *     regressing on a final attempt in real testing.
 *  3. Higher EQ overallScore.
 * A verdict of null (site has no calibrated threshold yet) counts as
 * "clears the EQ gate" — there is no EQ gate to fail in that case.
 */
export function pickBestAttemptIndex(attempts: DraftAttempt[]): number {
  if (attempts.length === 0) {
    throw new Error('pickBestAttemptIndex: no attempts given');
  }
  let bestIndex = 0;
  for (let i = 1; i < attempts.length; i++) {
    if (isBetter(attempts[i], attempts[bestIndex])) bestIndex = i;
  }
  return bestIndex;
}

function gatesCleared(a: DraftAttempt): number {
  const plagiarismOk = a.plagiarismPassed !== false;
  const eqOk = a.verdict === null || a.verdict.passes;
  const voiceOk = a.voiceMatch.driftStatus !== 'flagged';
  return (plagiarismOk ? 1 : 0) + (eqOk ? 1 : 0) + (voiceOk ? 1 : 0);
}

function isBetter(candidate: DraftAttempt, current: DraftAttempt): boolean {
  const candidateGates = gatesCleared(candidate);
  const currentGates = gatesCleared(current);
  if (candidateGates !== currentGates) return candidateGates > currentGates;

  const candidateSigma = candidate.voiceMatch.distanceSigma ?? Infinity;
  const currentSigma = current.voiceMatch.distanceSigma ?? Infinity;
  if (candidateSigma !== currentSigma) return candidateSigma < currentSigma;

  return candidate.score.overallScore > current.score.overallScore;
}
