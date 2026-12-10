/**
 * eq-ce calibrate-threshold — derive a site's EQ quality threshold
 * (P3) from a real sample of its own published articles: an overall
 * bar plus a floor per category. Same standalone-Nest-context pattern
 * as draft.command.ts, for the same reason — this reuses real,
 * non-trivial logic (ScoringPort, the LLM-judge call) rather than
 * duplicating it for the CLI.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonFlags, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import { LoggingModule } from '../logging/logging.module';
import { ScoringModule } from '../scoring/scoring.module';
import { CalibrateSiteThresholdUseCase } from '../scoring/application/use-cases/calibrate-site-threshold.use-case';
import type { SiteThreshold } from '../scoring/domain/threshold';

@Module({ imports: [LoggingModule, ScoringModule] })
class CalibrateThresholdCliModule {}

async function calibrateThresholdAction(flags: CommonFlags, logger: RunLogger): Promise<SiteThreshold> {
  if (!flags.site) {
    throw new Error('--site is required');
  }

  const appContext = await NestFactory.createApplicationContext(CalibrateThresholdCliModule, { logger: false });
  try {
    const useCase = appContext.get(CalibrateSiteThresholdUseCase);
    const t0 = Date.now();
    const threshold = await useCase.execute(flags.site);
    logger.recordStep('calibrate_threshold', Date.now() - t0);
    logger.recordApiCall();
    return threshold;
  } finally {
    await appContext.close();
  }
}

export function calibrateThresholdLifecycle() {
  return withRunLifecycle(
    'calibrate-threshold',
    new RunLogger(),
    calibrateThresholdAction,
    (result: unknown, flags: CommonFlags) => {
      const t = result as SiteThreshold;
      const floorLines = Object.entries(t.categoryFloors)
        .map(([category, floor]) => `    ${category}: ${floor.toFixed(1)}`)
        .join('\n');
      return [
        `calibrated EQ threshold for site=${flags.site} (from ${t.sampleSize} real published articles):`,
        `  overall threshold: ${t.overallThreshold.toFixed(1)}/100`,
        `  category floors:`,
        floorLines,
        `  calibrated at: ${t.calibratedAt}`,
        ...(t.lowConfidence
          ? [
              '  low confidence: small sample (< 15 usable articles) — the bar is noisy; ' +
                're-run calibrate-threshold as the site grows',
            ]
          : []),
        `  saved to ~/.eq-ce/site-thresholds/`,
      ].join('\n');
    },
  );
}
