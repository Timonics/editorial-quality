import { FEEDBACK_CATEGORIES, isFeedbackCategory } from './editor-feedback';

describe('isFeedbackCategory', () => {
  it('accepts every real category', () => {
    for (const c of FEEDBACK_CATEGORIES) {
      expect(isFeedbackCategory(c)).toBe(true);
    }
  });

  it('rejects an unknown value', () => {
    expect(isFeedbackCategory('vibes')).toBe(false);
  });

  it('is case-sensitive — "Tone" is not "tone"', () => {
    expect(isFeedbackCategory('Tone')).toBe(false);
  });
});
