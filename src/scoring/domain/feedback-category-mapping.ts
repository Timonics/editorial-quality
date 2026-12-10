import type { FeedbackCategory } from '../../feedback/domain/editor-feedback';
import type { MetricCategory } from './ports/scoring.port';

/**
 * Maps the 8 editor-feedback categories (P5 / EQ-CE-16, plus Mechanism
 * A's 'seo') onto the 6 EQ scoring categories, so a per-writer
 * recalibration can turn "the editor keeps flagging X" into "weight EQ
 * category Y more heavily for this writer's future drafts."
 *
 * This mapping is a judgment call, not settled science — same honesty
 * this codebase already applies to METRIC_WEIGHTS and the threshold
 * percentile choice. Two things worth flagging explicitly:
 *  - EDITORIAL absorbs 3 of the 8 categories (missingAngle, offBrand,
 *    length) because it's the closest thing this taxonomy has to a
 *    general "editorial judgment" bucket — there's no dedicated
 *    "depth" or "brand voice" scoring category to map to instead.
 *  - 'seo' maps to the SEO category 1:1 (Mechanism A, 2026-10): the
 *    structured review's "this won't rank" complaint now moves SEO's
 *    per-writer weight, closing the previously documented gap where no
 *    feedback category could affect SEO at all.
 */
export const FEEDBACK_TO_METRIC_CATEGORY: Record<FeedbackCategory, MetricCategory> = {
  tone: 'CLARITY_READABILITY',
  structure: 'STRUCTURE_FLOW',
  missingAngle: 'EDITORIAL',
  factual: 'ACCURACY',
  sourceQuality: 'SOURCES_EVIDENCE',
  offBrand: 'EDITORIAL',
  length: 'EDITORIAL',
  seo: 'SEO',
};
