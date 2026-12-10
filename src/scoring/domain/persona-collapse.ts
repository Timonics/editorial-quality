/**
 * Per-site persona-collapse verdict (the cross-writer sanity gate from
 * P2 of the EQ-CE milestones, re-architected for the new pipeline).
 *
 * Different from the per-writer voice-match gate (src/persona/domain/voice-match.ts):
 *   - voice-match asks "does this draft sound like THIS writer's own average voice?"
 *   - SitePersonaCollapseVerdict asks "are these writers distinguishable from each other?"
 *
 * The original EQ-CE-10 implementation (src/eq-ce/personas.command.ts +
 * src/eq-ce/distance.ts) used a fixed-threshold gate that fired falsely on every
 * real pilot-site writer pair (raw cosine was dominated by shared house-style
 * structural features, swamping the discriminative ones). That fixed-gate was
 * deliberately abandoned; this file re-introduces the site-level sanity check
 * with the sigma-relative gate that's the result of that real-world correction.
 *
 * IMPORTANT: this is INFORMATIONAL, not a hard block — drafting continues even
 * when verdict.status='collapse'. The verdict exists so DraftArticleUseCase
 * can surface a warning when an operator picks a writer who is statistically
 * a pair with another (drafts may be hard to distinguish). The hard-block
 * gate in the same pipeline is the SEPARATE site-threshold check, which
 * lives in src/scoring/domain/errors/writer-no-site-threshold.error.ts.
 */

import type { MetricCategory } from './ports/scoring.port';
import type { MetricResult, ArticleScore } from './ports/scoring.port';

/**
 * Mirrors src/eq-ce/distance.ts's RankedPair shape (SigmaCollapseThreshold
 * criterion: flagged when sigma <= -2.0). Deliberately redeclared rather
 * than imported — keeping the scoring/ module from depending on eq-ce/'
 * preserves the prior session's "each module owns its own public surface"
 * convention. The 8-line duplication is the cost of that boundary.
 */
export interface CollapsedWriterPair {
  writerA: string;
  writerB: string;
  /** Cosine distance in [0, 1], 0 = identical direction. */
  distance: number;
  /** How many population sigma below the mean (e.g. -2.5). */
  sigma: number;
}

export interface SitePersonaCollapseVerdict {
  readonly site: string;
  /** True iff zero pairs were flagged at the site level. Informational only — see file comment. */
  readonly passes: boolean;
  /**
   * 'ok'                  — zero flagged pairs
   * 'collapse'            — at least one flagged pair (site overall fails the gate)
   * 'unchecked'           — no cached verdict file for this site (operator hasn't run the check yet)
   */
  readonly status: 'ok' | 'collapse' | 'unchecked';
  readonly writerCount: number;
  readonly distanceStats: { mean: number; stddev: number } | null;
  readonly flaggedPairs: CollapsedWriterPair[];
  readonly evaluatedAt: string;
}

/** Below this many standard deviations below the population mean a pair is "collapsed" (matches EQ-CE-10's SIGMA_COLLAPSE_THRESHOLD = 2.0). */
export const SIGMA_COLLAPSE_THRESHOLD = 2.0;

/** Below this many writers the population mean/stddev is too unstable to trust — same precedent as EQ-CE-10's MIN_WRITERS_FOR_STATISTICAL_CHECK. */
export const MIN_WRITERS_FOR_COLLAPSE_CHECK = 5;

/**
 * Pure: convert a pairwise distance list + writer count into a verdict.
 * Duplicate of distance.ts's evaluatePersonas, deliberately small (8 lines
 * delta) and living in scoring/ so this module owns its public surface.
 * Same flagged criterion (sigma <= -2.0).
 *
 * `matrix` is the per-pair signed-delta list (each entry has at minimum
 * writerA, writerB, distance). Caller is expected to have already
 * computed mean and stddev of the off-diagonal distances and derived
 * each pair's sigma — that happens at the persistence boundary (see
 * persona-collapse-store.ts), keeping the persisted file self-contained.
 */
export function evaluateSitePersonaCollapse(
  pairs: Array<{ writerA: string; writerB: string; distance: number; sigma: number }>,
  writerCount: number,
  sigmaThreshold: number = SIGMA_COLLAPSE_THRESHOLD,
): { passes: boolean; status: 'ok' | 'collapse' | 'insufficient_data'; flaggedPairs: CollapsedWriterPair[] } {
  if (writerCount < MIN_WRITERS_FOR_COLLAPSE_CHECK) {
    return { passes: true, status: 'insufficient_data', flaggedPairs: [] };
  }
  const flaggedPairs: CollapsedWriterPair[] = pairs
    .filter((p) => p.sigma <= -sigmaThreshold)
    .map((p) => ({ writerA: p.writerA, writerB: p.writerB, distance: p.distance, sigma: p.sigma }));
  return {
    passes: flaggedPairs.length === 0,
    status: flaggedPairs.length === 0 ? 'ok' : 'collapse',
    flaggedPairs,
  };
}

/**
 * Result of DraftGatePersonaCollapseUseCase — what DraftArticleUseCase
 * actually consumes on the per-draft path. Distinct from
 * SitePersonaCollapseVerdict because it adds the per-writer check
 * (is THIS writer in any flagged pair?) and the operator-facing
 * warning text, but the underlying data is the same.
 *
 * `status` values:
 *   'unchecked' — verdict file doesn't exist yet; operator hasn't run the check.
 *                  Behavior: log DEBUG, proceed without warning.
 *   'pass'      — verdict exists and either passes or this writer isn't in any flagged pair.
 *                  Behavior: proceed without warning.
 *   'warn'      — verdict exists, this writer IS in a flagged pair.
 *                  Behavior: surface the paired writer(s) in DraftJob.warning.
 */
export type PersonaCollapseGateResult =
  | { status: 'unchecked' }
  | { status: 'pass' }
  | {
      status: 'warn';
      message: string;
      pairedWith: string[];
    };

/**
 * Look up an individual writer within a verified verdict:
 * returns the list of OTHER writers this one is statistically paired with
 * (empty if none). Pure; no IO.
 */
export function pairMembership(verdict: SitePersonaCollapseVerdict, writerSlug: string): string[] {
  return verdict.flaggedPairs
    .filter((p) => p.writerA === writerSlug || p.writerB === writerSlug)
    .map((p) => (p.writerA === writerSlug ? p.writerB : p.writerA));
}

/* MetricCategory is re-exported here so the gate use case can stay self-contained.
 * ArticleScore / MetricResult imports are kept for future-checkpoint compatibility —
 * the existing per-writer weights flow is the upper layer; this gate is orthogonal. */
export type { MetricCategory, MetricResult, ArticleScore };
