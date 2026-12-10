import { buildCoverImage, estimateReadingMinutes, normalizeSlug, parseArticlePayloadOverride } from './article-payload';

const ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '22222222-2222-4222-8222-222222222222';
const valid = { title: 'T', authorId: AUTHOR, content: [{ type: 'paragraph', data: { text: 'x' } }] };

describe('buildCoverImage', () => {
  it('builds the full coverImage when url, alt, width and height are known (publishable)', () => {
    expect(buildCoverImage({ url: 'https://img.example.com/a.jpg', alt: 'A cat', width: 1200, height: 630, credit: 'AP' })).toEqual({
      coverImage: { url: 'https://img.example.com/a.jpg', alt: 'A cat', caption: null, credit: 'AP', width: 1200, height: 630 },
      complete: true,
    });
  });

  it('falls back to coverImageUrl alone when details are missing (draft only)', () => {
    expect(buildCoverImage({ url: 'https://img.example.com/a.jpg' })).toEqual({ coverImageUrl: 'https://img.example.com/a.jpg', complete: false });
    expect(buildCoverImage(undefined)).toEqual({ complete: false });
  });

  it('rejects a non-http URL and bad dimensions', () => {
    expect(() => buildCoverImage({ url: 'javascript:alert(1)' })).toThrow(/http\(s\) URL/);
    expect(() => buildCoverImage({ url: 'https://x.test/a.png', alt: 'a', width: 0, height: 10 })).toThrow(/positive whole numbers/);
  });
});

describe('normalizeSlug / estimateReadingMinutes', () => {
  it("follows Calliope's slug rules", () => {
    expect(normalizeSlug('  GTA 6: Pre-load Guide! ')).toBe('gta-6-pre-load-guide');
  });

  it('estimates at least one minute', () => {
    expect(estimateReadingMinutes('word '.repeat(460))).toBe(2);
    expect(estimateReadingMinutes('')).toBe(1);
  });
});

describe('parseArticlePayloadOverride', () => {
  it('keeps only create-article fields, mints the id when absent, defaults to DRAFT', () => {
    const parsed = parseArticlePayloadOverride({ ...valid, junk: 'dropped', blogId: 'nope' }, ID);
    expect(parsed).toEqual({ id: ID, title: 'T', content: valid.content, authorId: AUTHOR, status: 'DRAFT' });
  });

  it.each([
    [[], /must be a JSON object/],
    [{ ...valid, title: '' }, /non-empty string/],
    [{ ...valid, authorId: 'jane' }, /author UUID/],
    [{ ...valid, content: [] }, /zero content blocks/],
    [{ ...valid, status: 'ARCHIVED' }, /never archives/],
    [{ ...valid, tagIds: ['not-a-uuid'] }, /tag UUIDs/],
    [{ ...valid, coverImageUrl: 'ftp://x' }, /http\(s\) URL/],
  ])('rejects %j', (raw, message) => {
    expect(() => parseArticlePayloadOverride(raw, ID)).toThrow(message);
  });
});
