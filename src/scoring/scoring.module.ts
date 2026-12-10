import { Module } from '@nestjs/common';
import { LlmModule } from '../drafting/llm.module';
import { WriterDirectoryModule } from '../writer-directory/writer-directory.module';
import { FeedbackModule } from '../feedback/feedback.module';
import { SCORING_PORT } from './domain/ports/scoring.port';
import { LocalEqScoringAdapter } from './infrastructure/local-eq-scoring.adapter';
import { CalibrationRunStore } from './infrastructure/calibration-run.store';
import { CalibrateSiteThresholdUseCase } from './application/use-cases/calibrate-site-threshold.use-case';
import { GetSiteThresholdUseCase } from './application/use-cases/get-site-threshold.use-case';
import { RecalibrateWriterWeightsUseCase } from './application/use-cases/recalibrate-writer-weights.use-case';
import { GetWriterCategoryWeightsUseCase } from './application/use-cases/get-writer-category-weights.use-case';
import { ScoringResolver } from './presentation/scoring.resolver';

/**
 * Imports FeedbackModule (P5 / EQ-CE-16) so RecalibrateWriterWeightsUseCase
 * can read a writer's aggregated feedback via GetWriterFeedbackSummaryUseCase
 * — reused, not re-implemented against the raw feedback files.
 */
@Module({
  imports: [LlmModule, WriterDirectoryModule, FeedbackModule],
  providers: [
    { provide: SCORING_PORT, useClass: LocalEqScoringAdapter },
    CalibrationRunStore,
    CalibrateSiteThresholdUseCase,
    GetSiteThresholdUseCase,
    RecalibrateWriterWeightsUseCase,
    GetWriterCategoryWeightsUseCase,
    ScoringResolver,
  ],
  exports: [SCORING_PORT, CalibrateSiteThresholdUseCase, GetSiteThresholdUseCase, RecalibrateWriterWeightsUseCase, GetWriterCategoryWeightsUseCase],
})
export class ScoringModule {}
