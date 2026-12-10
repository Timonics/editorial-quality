import { Injectable } from '@nestjs/common';
import { GetWriterFeedbackSummaryUseCase } from '../../../feedback/application/use-cases/get-writer-feedback-summary.use-case';
import { FEEDBACK_TO_METRIC_CATEGORY } from '../../domain/feedback-category-mapping';
import { ALL_CATEGORIES, DEFAULT_CATEGORY_WEIGHTS } from '../../domain/category-weights';
import type { MetricCategory } from '../../domain/ports/scoring.port';
import { persistWriterCategoryWeights, type WriterCategoryWeights } from '../../infrastructure/writer-category-weights-store';

/**
 * How much a category's weight can grow purely from concern share —
 * a category the editor flags 100% of the time gets weight
 * 1 + BOOST_FACTOR (3x baseline with BOOST_FACTOR=2), a category never
 * flagged stays at the baseline of 1. An adjustable constant, not
 * settled science — same honesty this codebase already applies to its
 * other calibration constants (METRIC_WEIGHTS, threshold percentiles).
 */
const BOOST_FACTOR = 2;

/**
 * Derives per-writer EQ category weights (P5 / EQ-CE-16) from that
 * writer's accumulated editor feedback — categories the editor raises
 * concerns on more often get weighted more heavily in that writer's
 * future EQ scoring, via FEEDBACK_TO_METRIC_CATEGORY's mapping.
 */
@Injectable()
export class RecalibrateWriterWeightsUseCase {
  constructor(private readonly getFeedbackSummary: GetWriterFeedbackSummaryUseCase) {}

  async execute(blogId: string, writerSlug: string): Promise<WriterCategoryWeights> {
    const summary = await this.getFeedbackSummary.execute(blogId, writerSlug);
    if (summary.totalSubmissions === 0) {
      throw new Error(`No editor feedback for "${writerSlug}" yet — nothing to recalibrate from. Use \`eq-ce feedback-submit\` first.`);
    }

    const concernCountByMetricCategory: Record<MetricCategory, number> = {
      ACCURACY: 0,
      CLARITY_READABILITY: 0,
      STRUCTURE_FLOW: 0,
      SOURCES_EVIDENCE: 0,
      EDITORIAL: 0,
      SEO: 0,
    };
    for (const [feedbackCategory, count] of Object.entries(summary.categoryConcernCounts)) {
      const metricCategory = FEEDBACK_TO_METRIC_CATEGORY[feedbackCategory as keyof typeof FEEDBACK_TO_METRIC_CATEGORY];
      concernCountByMetricCategory[metricCategory] += count;
    }
    const totalConcerns = Object.values(concernCountByMetricCategory).reduce((a, b) => a + b, 0);

    const weights: Record<MetricCategory, number> =
      totalConcerns === 0
        ? { ...DEFAULT_CATEGORY_WEIGHTS } // submissions exist, but no category was ever flagged — no signal to differentiate on
        : Object.fromEntries(
            ALL_CATEGORIES.map((c) => [c, 1 + (concernCountByMetricCategory[c] / totalConcerns) * BOOST_FACTOR]),
          ) as Record<MetricCategory, number>;

    const result: WriterCategoryWeights = {
      blogId,
      writerSlug,
      weights,
      derivedFromSubmissions: summary.totalSubmissions,
      recalibratedAt: new Date().toISOString(),
    };
    await persistWriterCategoryWeights(result);
    return result;
  }
}
