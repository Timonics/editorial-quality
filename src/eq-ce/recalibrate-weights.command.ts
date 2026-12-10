/**
 * eq-ce recalibrate-weights — derives a writer's per-category EQ
 * scoring weights (P5 / EQ-CE-16) from their accumulated editor
 * feedback. Same standalone-Nest-context pattern as
 * calibrate-threshold.command.ts, for the same reason: reuses real
 * business logic (ScoringModule -> FeedbackModule) instead of
 * duplicating it for the CLI.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonFlags, withRunLifecycle } from './common';
import { cliBlogId } from './dotenv';
import { RunLogger } from './run-logger';
import { LoggingModule } from '../logging/logging.module';
import { ScoringModule } from '../scoring/scoring.module';
import { RecalibrateWriterWeightsUseCase } from '../scoring/application/use-cases/recalibrate-writer-weights.use-case';
import type { WriterCategoryWeights } from '../scoring/infrastructure/writer-category-weights-store';

@Module({ imports: [LoggingModule, ScoringModule] })
class RecalibrateWeightsCliModule {}

async function recalibrateWeightsAction(flags: CommonFlags, logger: RunLogger): Promise<WriterCategoryWeights> {
  if (!flags.writer) {
    throw new Error('--writer <slug> is required');
  }

  const appContext = await NestFactory.createApplicationContext(RecalibrateWeightsCliModule, { logger: false });
  try {
    const useCase = appContext.get(RecalibrateWriterWeightsUseCase);
    const t0 = Date.now();
    const result = await useCase.execute(cliBlogId(flags.blogUuid), flags.writer);
    logger.recordStep('recalibrate_writer_weights', Date.now() - t0);
    return result;
  } finally {
    await appContext.close();
  }
}

export function recalibrateWeightsLifecycle() {
  return withRunLifecycle(
    'recalibrate-weights',
    new RunLogger(),
    recalibrateWeightsAction,
    (result: unknown) => {
      const r = result as WriterCategoryWeights;
      const weightLines = Object.entries(r.weights)
        .sort(([, a], [, b]) => b - a)
        .map(([category, weight]) => `    ${category}: ${weight.toFixed(2)}`)
        .join('\n');
      return [
        `recalibrated EQ weights for ${r.writerSlug} (from ${r.derivedFromSubmissions} editor review${r.derivedFromSubmissions === 1 ? '' : 's'}):`,
        weightLines,
        `  recalibrated at: ${r.recalibratedAt}`,
        `  saved to ~/.eq-ce/writer-weights/${r.blogId}/`,
      ].join('\n');
    },
  );
}
