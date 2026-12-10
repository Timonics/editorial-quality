import { FEEDBACK_TO_METRIC_CATEGORY } from './feedback-category-mapping';
import { FEEDBACK_CATEGORIES } from '../../feedback/domain/editor-feedback';
import { ALL_CATEGORIES } from './category-weights';

describe('FEEDBACK_TO_METRIC_CATEGORY', () => {
  it('maps every real feedback category to a real EQ metric category', () => {
    for (const feedbackCategory of FEEDBACK_CATEGORIES) {
      expect(ALL_CATEGORIES).toContain(FEEDBACK_TO_METRIC_CATEGORY[feedbackCategory]);
    }
  });

  it('maps the obvious direct pairs correctly', () => {
    expect(FEEDBACK_TO_METRIC_CATEGORY.structure).toBe('STRUCTURE_FLOW');
    expect(FEEDBACK_TO_METRIC_CATEGORY.factual).toBe('ACCURACY');
    expect(FEEDBACK_TO_METRIC_CATEGORY.sourceQuality).toBe('SOURCES_EVIDENCE');
  });

  it('maps the seo feedback category to the SEO metric category (Mechanism A closed the documented gap)', () => {
    expect(FEEDBACK_TO_METRIC_CATEGORY.seo).toBe('SEO');
  });
});
