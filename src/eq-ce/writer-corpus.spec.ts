import { isNonIndividualByline } from './writer-corpus';

describe('isNonIndividualByline', () => {
  const saved = process.env.EQ_EXCLUDED_BYLINES;
  afterEach(() => {
    if (saved === undefined) delete process.env.EQ_EXCLUDED_BYLINES;
    else process.env.EQ_EXCLUDED_BYLINES = saved;
  });

  it('flags generic house bylines, including CMS auto-increment suffixes', () => {
    for (const slug of ['admin', 'admin-2', 'editorial-team', 'staff-3', 'guest-author']) {
      expect(isNonIndividualByline(slug)).toBe(true);
    }
  });

  it('leaves real people alone (including one-word names)', () => {
    for (const slug of ['jane-doe', 'madonna', 'editor-in-chief-jane', null]) {
      expect(isNonIndividualByline(slug)).toBe(false);
    }
  });

  it('adds per-deployment exclusions from EQ_EXCLUDED_BYLINES', () => {
    process.env.EQ_EXCLUDED_BYLINES = 'acme-brand, Legal-Account';
    expect(isNonIndividualByline('acme-brand')).toBe(true);
    expect(isNonIndividualByline('legal-account')).toBe(true);
    expect(isNonIndividualByline('jane-doe')).toBe(false);
  });
});
