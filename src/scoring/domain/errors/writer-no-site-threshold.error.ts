/**
 * Thrown by DraftGateSiteThresholdUseCase when no calibrated EQ threshold
 * exists for the requested site. The DraftArticleUseCase surfaces this on
 * the DraftJob's errorMessage field — the operator then runs
 * `eq-ce calibrate-threshold --site <site>` (CLI) or clicks "Calibrate Site
 * Threshold" in the dashboard, both of which persist the same file at
 * `~/.eq-ce/site-thresholds/<site>.json` that this gate reads.
 *
 * Distinct from the persona-collapse (informational only) gate — this one
 * IS a hard block. See src/scoring/domain/persona-collapse.ts for the
 * complementary (non-blocking) gate.
 */
export class WriterNoSiteThresholdError extends Error {
  constructor(public readonly site: string) {
    super(
      `No calibrated EQ threshold exists for site "${site}". ` +
        `Run \`eq-ce calibrate-threshold --site ${site}\` (or click "Calibrate Site Threshold" in the dashboard) first; ` +
        'drafting is blocked until a real, sample-derived bar exists so the rewrite loop has a real target.',
    );
    this.name = 'WriterNoSiteThresholdError';
  }
}
