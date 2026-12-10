import { Injectable } from '@nestjs/common';
import { DEFAULT_CATEGORY_WEIGHTS } from '../../domain/category-weights';
import type { MetricCategory } from '../../domain/ports/scoring.port';
import { loadWriterCategoryWeights } from '../../infrastructure/writer-category-weights-store';

/**
 * Always returns a usable weight set — the default (equal) weights
 * when a writer has never been recalibrated, unlike site-threshold's
 * "null means not yet calibrated" pattern. Scoring can always proceed;
 * there's no invalid/unset state to signal here.
 */
@Injectable()
export class GetWriterCategoryWeightsUseCase {
  /** No blog (no client context and no CALLIOPE_BLOG_ID) means no per-writer signal: equal weights, never another blog's. */
  async execute(blogId: string | null, writerSlug: string): Promise<Record<MetricCategory, number>> {
    if (!blogId) return DEFAULT_CATEGORY_WEIGHTS;
    const persisted = await loadWriterCategoryWeights(blogId, writerSlug);
    return persisted?.weights ?? DEFAULT_CATEGORY_WEIGHTS;
  }
}
