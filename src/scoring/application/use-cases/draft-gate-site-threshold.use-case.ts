import { Injectable } from '@nestjs/common';
import { GetSiteThresholdUseCase } from './get-site-threshold.use-case';
import { WriterNoSiteThresholdError } from '../../domain/errors/writer-no-site-threshold.error';

/**
 * Hard-block gate — DraftArticleUseCase.run() calls this BEFORE the LLM
 * draft call. Returns the persisted SiteThreshold verbatim on success;
 * throws WriterNoSiteThresholdError when the operator has not run
 * `eq-ce calibrate-threshold --site <site>` (or its dashboard equivalent)
 * yet.
 *
 * Why a hard block, not a soft warning: today's soft-warning fallback
 * (rewrite-only-on-voice-drift) silently degrades the pipeline — the
 * EQ-score-driven half of the rewrite loop is skipped on uncalibrated
 * sites, producing drafts that nobody knows didn't go through the bar.
 * The hard block makes the prereq visible: no calibration = no draft,
 * with a clear actionable message naming both the CLI and dashboard
 * paths to fulfil the prereq.
 */
@Injectable()
export class DraftGateSiteThresholdUseCase {
  constructor(private readonly getThreshold: GetSiteThresholdUseCase) {}

  async execute(site: string) {
    const threshold = await this.getThreshold.execute(site);
    if (!threshold) {
      throw new WriterNoSiteThresholdError(site);
    }
    return threshold;
  }
}
