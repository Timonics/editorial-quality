import { Injectable } from '@nestjs/common';
import type { SiteThreshold } from '../../domain/threshold';
import { loadSiteThreshold } from '../../infrastructure/site-threshold-store';

/** Reads the persisted calibration — returns null (a clear "not yet calibrated" signal) rather than a silent default when missing. Callers decide what fallback behavior is appropriate for their own context. */
@Injectable()
export class GetSiteThresholdUseCase {
  async execute(site: string): Promise<SiteThreshold | null> {
    return loadSiteThreshold(site);
  }
}
