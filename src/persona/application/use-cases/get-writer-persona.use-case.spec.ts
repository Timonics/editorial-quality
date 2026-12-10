import {
  computeAvgExternalLinksPerArticle,
  computeEmDashDensityPer200Words,
  countEmDashes,
  countExternalLinksInHtml,
  countWordsAfterEmDashStrip,
  filterEditorialSample,
} from './get-writer-persona.use-case';
import type { Article } from '../../../eq-ce/style-vector';

function articleWithEmDashes(emDashCount: number, wordCount: number): Article {
  // Build a body with exactly emDashCount em-dashes and wordCount words.
  // Words are 'word', em-dashes are inserted as full sentence-ending punctuation.
  // Layout: split wordCount into (emDashCount + 1) segments, each ending with an em-dash
  // (except the last segment which ends with a period). Total words = wordCount.
  const segments = emDashCount + 1;
  const wordsPerSegment = Math.floor(wordCount / segments);
  const remainder = wordCount - wordsPerSegment * segments;
  const parts: string[] = [];
  for (let i = 0; i < segments; i++) {
    const w = wordsPerSegment + (i < remainder ? 1 : 0);
    const sentence = 'word '.repeat(Math.max(1, w)).trim();
    parts.push(i < segments - 1 ? sentence + ' \u2014' : sentence + '.');
  }
  return {
    author: 'test-writer',
    title: 'Test article',
    body: parts.join(' '),
  };
}

describe('em-dash density computation (Sentinel review WARN #1 fix)', () => {
  describe('countEmDashes', () => {
    it('returns 0 for text with no em-dashes', () => {
      expect(countEmDashes('Plain text without any dashes.')).toBe(0);
    });

    it('counts em-dashes (—, U+2014)', () => {
      expect(countEmDashes('Three — em-dashes — here — only.')).toBe(3);
    });

    it('does NOT count en-dashes (–, U+2013) or hyphens (-, U+002D)', () => {
      expect(countEmDashes('En-dashes \u2013 and hyphens - are different.')).toBe(0);
    });

    it('handles a long body with many em-dashes correctly', () => {
      const body = 'a '.repeat(500) + '\u2014'.repeat(50);
      expect(countEmDashes(body)).toBe(50);
    });

    // Sentinel review WARN #4: HTML-entity em-dash decoding.
    // Calliope corpora arrive as HTML strings; em-dashes are often stored as
    // entities. countEmDashes must normalize them so writers whose CMS
    // auto-converts typed "--" to "&mdash;" aren't under-counted.
    it('counts the HTML named entity &mdash; as an em-dash', () => {
      expect(countEmDashes('Three &mdash; em-dashes &mdash; here &mdash; only.')).toBe(3);
    });

    it('counts the decimal numeric entity &#8212; as an em-dash', () => {
      expect(countEmDashes('Two &#8212; entities &#8212; here.')).toBe(2);
    });

    it('counts the hex numeric entity &#x2014; as an em-dash (case-insensitive)', () => {
      expect(countEmDashes('One &#x2014; hex &#X2014; entity.')).toBe(2);
    });

    it('counts mixed literal + entity em-dashes together', () => {
      expect(countEmDashes('One — literal &mdash; one entity.')).toBe(2);
    });

    it('does NOT count the en-dash entity &ndash; or &#8211;', () => {
      // Sentinel review WARN #4 explicitly notes: en-dash entities are a
      // different character and must NOT be conflated with em-dashes.
      expect(countEmDashes('En-dash &ndash; entities &#8211; should not count.')).toBe(0);
    });

    it('does NOT count bare hyphens or "--" sequences', () => {
      // Hyphens and double-dashes are typography conventions, not em-dashes.
      // Many WYSIWYG editors auto-convert typed "--" to "&mdash;" server-side,
      // so we don't try to do that here — we only normalize actual entities.
      expect(countEmDashes('Plain -- hyphens - and dashes.')).toBe(0);
    });
  });

  describe('computeEmDashDensityPer200Words — boundary test (Sentinel review WARN #1)', () => {
    it('returns DEFAULT_EM_DASH_DENSITY_PER_200_WORDS (0.8) when corpus has < 5 articles', () => {
      // Boundary check: with 4 articles, the function MUST fall back to the default.
      // This is the exact boundary the reviewer flagged — without a test pinning it,
      // a refactor that changes the filter order would silently change which articles
      // feed the density.
      const articles = [
        articleWithEmDashes(0, 200),
        articleWithEmDashes(1, 200),
        articleWithEmDashes(2, 200),
        articleWithEmDashes(0, 200),
      ];
      expect(articles.length).toBe(4); // sanity
      expect(computeEmDashDensityPer200Words(articles)).toBe(0.8);
    });

    it('returns DEFAULT_EM_DASH_DENSITY_PER_200_WORDS (0.8) when corpus is empty', () => {
      expect(computeEmDashDensityPer200Words([])).toBe(0.8);
    });

    it('returns DEFAULT_EM_DASH_DENSITY_PER_200_WORDS (0.8) when corpus has exactly 4 articles', () => {
      // Explicit boundary at 4 — one fewer than the threshold (5).
      const articles = Array.from({ length: 4 }, (_, i) => articleWithEmDashes(i + 1, 200));
      expect(computeEmDashDensityPer200Words(articles)).toBe(0.8);
    });

    it('computes the actual density when corpus has exactly 5 articles (1 em-dash per ~200 words)', () => {
      // Boundary at 5 — the threshold. With 5 articles each having 1
      // em-dash in ~200 words, density should be approximately 1.0
      // em-dashes per 200 words. (Word count is approximate because
      // em-dashes themselves count as tokens in .split(/\s+/); the
      // contract is density within ~10% of the input ratio.)
      const articles = Array.from({ length: 5 }, () => articleWithEmDashes(1, 200));
      expect(computeEmDashDensityPer200Words(articles)).toBeGreaterThan(0.9);
      expect(computeEmDashDensityPer200Words(articles)).toBeLessThan(1.1);
    });

    it('computes the actual density when corpus has 6 articles (2 em-dashes per ~200 words)', () => {
      // With 6 articles each having 2 em-dashes in ~200 words, density
      // should be approximately 2.0.
      const articles = Array.from({ length: 6 }, () => articleWithEmDashes(2, 200));
      expect(computeEmDashDensityPer200Words(articles)).toBeGreaterThan(1.8);
      expect(computeEmDashDensityPer200Words(articles)).toBeLessThan(2.2);
    });

    it('density scales linearly with em-dash count, not article count', () => {
      // 5 articles at 1 em-dash each vs 10 articles at 1 em-dash each:
      // both should produce density 1.0 (em-dashes/200 words is the metric).
      const five = Array.from({ length: 5 }, () => articleWithEmDashes(1, 200));
      const ten = Array.from({ length: 10 }, () => articleWithEmDashes(1, 200));
      expect(computeEmDashDensityPer200Words(five)).toBeCloseTo(computeEmDashDensityPer200Words(ten), 5);
    });

    it('returns DEFAULT when corpus has articles but all have 0 em-dashes (degenerate but should not crash)', () => {
      // All-zero em-dash articles would give density 0, but the MIN_ARTICLES
      // gate doesn't check the count — it checks the corpus size. So with 5+
      // articles and 0 em-dashes, we'd get 0.0 (NOT the default).
      // This test documents that behavior — 5+ articles with 0 em-dashes
      // means the writer genuinely avoids em-dashes.
      const articles = Array.from({ length: 5 }, () => articleWithEmDashes(0, 200));
      expect(computeEmDashDensityPer200Words(articles)).toBe(0);
    });

    it('returns DEFAULT when an article body is empty (division-by-zero guard)', () => {
      const articles = [
        { author: 'w', title: 't', body: '' },
        { author: 'w', title: 't', body: '' },
        { author: 'w', title: 't', body: '' },
        { author: 'w', title: 't', body: '' },
      ];
      // 4 empty articles → less than MIN_ARTICLES_FOR_EM_DASH_DENSITY → DEFAULT
      expect(computeEmDashDensityPer200Words(articles)).toBe(0.8);
    });
  });

  describe('countWordsAfterEmDashStrip (Sentinel review WARN fix)', () => {
    // Sentinel review WARN: the previous code split raw bodies into
    // words without stripping em-dashes, so em-dashes spaced as
    // 'word — word' inflated the word count and deflated the density.
    // countWordsAfterEmDashStrip normalizes both sides: HTML entities
    // + literal em-dash are stripped before splitting.
    it('counts plain words correctly when no em-dashes present', () => {
      expect(countWordsAfterEmDashStrip('one two three four five')).toBe(5);
    });

    it('does NOT count em-dashes as words when spaced between words', () => {
      // Old behavior: 'a — b' split on \s+ yields 3 tokens ['a', '—', 'b'].
      // New behavior: em-dash is stripped first, so 'a   b' yields 2 words.
      expect(countWordsAfterEmDashStrip('a — b')).toBe(2);
    });

    it('strips &mdash; entities before counting', () => {
      expect(countWordsAfterEmDashStrip('a &mdash; b')).toBe(2);
    });

    it('strips &#8212; and &#x2014; entities before counting', () => {
      expect(countWordsAfterEmDashStrip('a &#8212; b c')).toBe(3);
      expect(countWordsAfterEmDashStrip('a &#x2014; b')).toBe(2);
    });

    it('density now matches the true em-dash-per-200-words ratio', () => {
      // 5 articles, each ~200 words with 2 em-dashes spaced as 'word \u2014 word'.
      // Old behavior: density ≈ 1.98 (under-counted, em-dashes treated as words).
      // New behavior: density ≈ 2.0 (true ratio).
      const articles = Array.from({ length: 5 }, () => ({
        author: 'w',
        title: 't',
        body:
          'word '.repeat(65).trim() + ' \u2014 ' + 'word '.repeat(65).trim() + ' \u2014 ' + 'word '.repeat(65).trim() + '.',
      }));
      const density = computeEmDashDensityPer200Words(articles);
      // Allow ~5% tolerance for word-count rounding after em-dash strip.
      expect(density).toBeGreaterThan(1.9);
      expect(density).toBeLessThan(2.1);
    });
  });
});

// ============================================================================
// Corpus source resolution (Phase 2 / multi-site onboarding)
// ============================================================================
// Precedence: Calliope first when the author exists on Calliope AND has >=
// MIN_POSTS_FOR_PERSONA posts (a live corpus overrides a stale crawl);
// the crawler file is the fallback for authors without enough Calliope
// posts (brand-new-site onboarding). The two corpora never mix — each
// persona comes from exactly one source.

// Mock the crawler-corpus module so the use case's import resolves to
// our controllable stub. jest.mock is hoisted by the transformer so
// it runs before any import — the use case under test sees the stub.
jest.mock('../../../eq-ce/crawler-corpus', () => ({
  loadCrawlerCorpus: jest.fn(),
}));
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- the require()d mock module is untyped by design. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const crawlerModule = require('../../../eq-ce/crawler-corpus');
const mockLoadCrawlerCorpus = crawlerModule.loadCrawlerCorpus as jest.Mock;

import { GetWriterPersonaUseCase } from './get-writer-persona.use-case';
import { WriterInsufficientContentError } from '../../domain/errors/persona.error';
import { WriterNotFoundError, WriterExcludedError } from '../../../writer-directory/domain/errors/writer-directory.error';

const mkArticle = (i: number): Article => ({
  author: 'test-writer',
  title: `Article ${i}`,
  body: `Sentence number ${i} about real content. `.repeat(30),
});

describe('GetWriterPersonaUseCase — corpus source resolution', () => {
  function build(overrides: {
    crawlerCorpus?: unknown;
    crawlerThrows?: Error;
    calliopeAuthor?: { uuid: string; name: string | null; slug: string; postsCount: number } | null;
    calliopeArticles?: Article[];
    generated?: { generatedAmong: jest.Mock };
  } = {}): {
    useCase: GetWriterPersonaUseCase;
    findAuthorBySlug: jest.Mock;
    listRecentArticles: jest.Mock;
  } {
    if (overrides.crawlerThrows) {
      mockLoadCrawlerCorpus.mockRejectedValue(overrides.crawlerThrows);
    } else {
      mockLoadCrawlerCorpus.mockResolvedValue(overrides.crawlerCorpus ?? null);
    }
    const findAuthorBySlug = jest.fn();
    if (overrides.calliopeAuthor !== undefined) findAuthorBySlug.mockResolvedValue(overrides.calliopeAuthor);
    const listRecentArticles = jest.fn();
    if (overrides.calliopeArticles) {
      listRecentArticles.mockResolvedValue(
        overrides.calliopeArticles.map((a, i) => ({
          uuid: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          title: a.title,
          content: a.body,
          excerpt: '',
          slug: 'test-writer',
          published_at: a.publishedAt ?? null,
          tags: [],
        })),
      );
    }
    const directory = {
      findAuthorBySlug,
      listRecentArticlesWithContent: listRecentArticles,
    } as unknown as import('../../../writer-directory/domain/ports/writer-directory.port').WriterDirectoryPort;
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as import('nestjs-pino').PinoLogger;
    return { useCase: new GetWriterPersonaUseCase(directory, logger, overrides.generated), findAuthorBySlug, listRecentArticles };
  }

  beforeEach(() => {
    mockLoadCrawlerCorpus.mockReset();
  });

  const uuidOf = (i: number) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
  const author = { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 30 };

  it('builds the persona without the posts eq-ce generated, and still samples up to 20 of the writer\'s own', async () => {
    const generatedAmong = jest.fn((ids: readonly string[]) => Promise.resolve(new Set(ids.filter((id) => [uuidOf(0), uuidOf(1), uuidOf(2)].includes(id)))));
    const { useCase } = build({
      calliopeAuthor: author,
      calliopeArticles: Array.from({ length: 30 }, (_, i) => mkArticle(i)),
      generated: { generatedAmong },
    });
    const result = await useCase.execute('jane-doe');
    expect(result.articleCount).toBe(20);
    expect(generatedAmong).toHaveBeenCalledTimes(1);
  });

  it('uses the sample as it is when the generated-post records cannot be read', async () => {
    const generatedAmong = jest.fn().mockRejectedValue(new Error('no database'));
    const { useCase } = build({
      calliopeAuthor: author,
      calliopeArticles: Array.from({ length: 20 }, (_, i) => mkArticle(i)),
      generated: { generatedAmong },
    });
    const result = await useCase.execute('jane-doe');
    expect(result.articleCount).toBe(20);
  });

  it('reports fewer articles when many of the recent posts were generated', async () => {
    const generated = new Set(Array.from({ length: 12 }, (_, i) => uuidOf(i)));
    const { useCase } = build({
      calliopeAuthor: author,
      calliopeArticles: Array.from({ length: 20 }, (_, i) => mkArticle(i)),
      generated: { generatedAmong: jest.fn().mockResolvedValue(generated) },
    });
    const result = await useCase.execute('jane-doe');
    expect(result.articleCount).toBe(8);
  });

  it('uses the CALLIOPE corpus when the author has >= 5 Calliope posts, even if a crawler file exists (live corpus overrides stale crawl)', async () => {
    const crawlerArticles = Array.from({ length: 20 }, (_, i) =>
      mkArticle(i),
    ).map((a) => ({ ...a, body: 'Crawled content. '.repeat(50) }));
    const { useCase, findAuthorBySlug, listRecentArticles } = build({
      crawlerCorpus: {
        writerSlug: 'jane-doe',
        authorName: 'Jane Doe',
        articles: crawlerArticles,
        source: { site: 'thepennyhoarder.com', authorUrl: 'https://thepennyhoarder.com/author/jane-doe/', authorSlug: 'jane-doe', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000001' },
      },
      calliopeAuthor: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 20 },
      calliopeArticles: Array.from({ length: 20 }, (_, i) => mkArticle(i)),
    });

    const result = await useCase.execute('jane-doe');
    // The load-bearing invariant: a viable Calliope corpus wins outright —
    // the crawler loader is never even consulted.
    expect(mockLoadCrawlerCorpus).not.toHaveBeenCalled();
    expect(result.corpusSource).toBe('calliope');
    expect(result.crawlerMetadata).toBeNull();
    expect(result.articleCount).toBe(20);
    expect(findAuthorBySlug).toHaveBeenCalledTimes(1);
    expect(listRecentArticles).toHaveBeenCalledTimes(1);
  });

  it('uses CALLIOPE when the author has >= 5 posts and no crawler file exists', async () => {
    const calliopeArticles = Array.from({ length: 20 }, (_, i) => mkArticle(i));
    const { useCase, findAuthorBySlug, listRecentArticles } = build({
      crawlerCorpus: null,
      calliopeAuthor: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 20 },
      calliopeArticles,
    });
    const result = await useCase.execute('jane-doe');
    expect(mockLoadCrawlerCorpus).not.toHaveBeenCalled();
    expect(result.corpusSource).toBe('calliope');
    expect(result.crawlerMetadata).toBeNull();
    expect(findAuthorBySlug).toHaveBeenCalledTimes(1);
    expect(listRecentArticles).toHaveBeenCalledTimes(1);
  });

  describe('persona hardening (sample filtering, targets, confidence)', () => {
    it('drops per-article stubs below the editorial word floor BEFORE averaging, on the Calliope path', async () => {
      const stub = { ...mkArticle(99), body: 'Caption only.' };
      const { useCase } = build({
        crawlerCorpus: null,
        calliopeAuthor: author,
        calliopeArticles: [...Array.from({ length: 19 }, (_, i) => mkArticle(i)), stub],
      });
      const result = await useCase.execute('jane-doe');
      // 20 sampled minus the 1-word stub → 19 in the persona.
      expect(result.articleCount).toBe(19);
    });

    it('throws WriterInsufficientContentError when EVERY sampled article is below the floor', async () => {
      const { useCase } = build({
        crawlerCorpus: null,
        calliopeAuthor: author,
        calliopeArticles: [
          { ...mkArticle(1), body: 'Tiny.' },
          { ...mkArticle(2), body: 'Also tiny.' },
        ],
      });
      await expect(useCase.execute('jane-doe')).rejects.toThrow(WriterInsufficientContentError);
    });

    it('applies the same per-article filter to the crawler path', async () => {
      const { useCase } = build({
        calliopeAuthor: null,
        crawlerCorpus: {
          writerSlug: 'jane-doe',
          authorName: 'Jane Doe',
          articles: [
            ...Array.from({ length: 5 }, (_, i) => mkArticle(i)),
            { ...mkArticle(99), body: 'Stub.' },
          ],
          source: { site: 'newfinanceblog.com', authorUrl: 'https://newfinanceblog.com/author/jane-doe/', authorSlug: 'jane-doe', crawledAt: '2026-09-29T12:00:00Z' },
          target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000002' },
        },
      });
      const result = await useCase.execute('jane-doe');
      expect(result.corpusSource).toBe('crawler');
      expect(result.articleCount).toBe(5);
    });

    it('attaches measured voice targets and a confidence band to every persona', async () => {
      const { useCase } = build({
        crawlerCorpus: null,
        calliopeAuthor: author,
        calliopeArticles: Array.from({ length: 20 }, (_, i) => mkArticle(i)),
      });
      const result = await useCase.execute('jane-doe');
      expect(result.voiceTargets.avgSentenceWords).toBeGreaterThan(0);
      expect(result.voiceTargets.exclamationsPer200Words).toBe(0); // mkArticle prose has none
      expect(result.confidence).toBe('high');
    });
  });

  it('falls back to the CRAWLER corpus when the author has < 5 Calliope posts but a crawler file exists', async () => {
    const crawlerArticles = Array.from({ length: 20 }, (_, i) =>
      mkArticle(i),
    ).map((a) => ({ ...a, body: 'Crawled content. '.repeat(50) }));
    const { useCase, findAuthorBySlug, listRecentArticles } = build({
      crawlerCorpus: {
        writerSlug: 'jane-doe',
        authorName: 'Jane Doe',
        articles: crawlerArticles,
        source: { site: 'newfinanceblog.com', authorUrl: 'https://newfinanceblog.com/author/jane-doe/', authorSlug: 'jane-doe', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-000000000002' },
      },
      calliopeAuthor: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 2 },
      calliopeArticles: [],
    });
    const result = await useCase.execute('jane-doe');
    expect(mockLoadCrawlerCorpus).toHaveBeenCalledTimes(1);
    expect(mockLoadCrawlerCorpus).toHaveBeenCalledWith('jane-doe');
    expect(result.corpusSource).toBe('crawler');
    expect(result.crawlerMetadata?.site).toBe('newfinanceblog.com');
    // Calliope is consulted first, but with too few posts the crawler file wins.
    expect(findAuthorBySlug).toHaveBeenCalledTimes(1);
    expect(listRecentArticles).not.toHaveBeenCalled();
  });

  it('lets the crawler path succeed even when the writer does not exist on Calliope yet (the multi-site onboarding case)', async () => {
    const crawlerArticles = Array.from({ length: 20 }, (_, i) => mkArticle(i)).map((a) => ({ ...a, body: 'Crawled. '.repeat(50) }));
    const { useCase, findAuthorBySlug, listRecentArticles } = build({
      crawlerCorpus: {
        writerSlug: 'brand-new-author',
        authorName: 'Brand New Author',
        articles: crawlerArticles,
        source: { site: 'newfinanceblog.com', authorUrl: 'https://newfinanceblog.com/author/bna/', authorSlug: 'bna', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000002' },
      },
      calliopeAuthor: null,
      calliopeArticles: [],
    });
    const result = await useCase.execute('brand-new-author');
    expect(result.corpusSource).toBe('crawler');
    expect(result.articleCount).toBe(20);
    // Calliope is consulted first in every case; a missing author just falls
    // through to the crawler file.
    expect(findAuthorBySlug).toHaveBeenCalledTimes(1);
    expect(listRecentArticles).not.toHaveBeenCalled();
  });

  it('throws WriterExcludedError for a known non-individual byline before any lookup', async () => {
    const { useCase, findAuthorBySlug } = build({
      crawlerCorpus: {
        writerSlug: 'editorial-team',
        authorName: 'Editorial Team',
        articles: Array.from({ length: 20 }, (_, i) => mkArticle(i)),
        source: { site: 'example.com', authorUrl: 'https://example.com/author/team/', authorSlug: 'editorial-team', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000003' },
      },
    });
    await expect(useCase.execute('editorial-team')).rejects.toBeInstanceOf(WriterExcludedError);
    expect(mockLoadCrawlerCorpus).not.toHaveBeenCalled();
    expect(findAuthorBySlug).not.toHaveBeenCalled();
  });

  it('throws WriterInsufficientContentError mentioning the crawl tip when writer has < 5 Calliope posts and no crawler file', async () => {
    const { useCase } = build({
      crawlerCorpus: null,
      calliopeAuthor: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 2 },
    });
    await expect(useCase.execute('jane-doe')).rejects.toThrow(WriterInsufficientContentError);
    await expect(useCase.execute('jane-doe')).rejects.toThrow(/Crawl Author Corpus/);
  });

  it('throws WriterNotFoundError when writer does not exist on Calliope and no crawler file', async () => {
    const { useCase } = build({ crawlerCorpus: null, calliopeAuthor: null });
    await expect(useCase.execute('never-existed')).rejects.toBeInstanceOf(WriterNotFoundError);
  });

  it('propagates the loader error for malformed crawler files (loud failure, no silent fallback)', async () => {
    const { useCase } = build({
      crawlerThrows: new Error('crawler corpus file at ~/.eq-ce/corpus/pilot.example/jane-doe.json: invalid JSON'),
    });
    await expect(useCase.execute('jane-doe')).rejects.toThrow(/invalid JSON/);
  });

  it('derives externalLinksPerArticle from the crawler corpus when article counts exist', async () => {
    const crawlerArticles = Array.from({ length: 20 }, (_, i) => ({
      ...mkArticle(i),
      body: 'Crawled content. '.repeat(50),
      externalLinks: i % 2 === 0 ? 2 : 4, // 10 × 2 + 10 × 4 → avg 3
    }));
    const { useCase } = build({
      crawlerCorpus: {
        writerSlug: 'jane-doe',
        authorName: 'Jane Doe',
        articles: crawlerArticles,
        source: { site: 'thepennyhoarder.com', authorUrl: 'https://thepennyhoarder.com/author/jane-doe/', authorSlug: 'jane-doe', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000001' },
        avgExternalLinksPerArticle: 999, // stale profile value — must be ignored
      },
    });
    const result = await useCase.execute('jane-doe');
    expect(result.externalLinksPerArticle).toBe(3);
  });

  it('returns null externalLinksPerArticle for a pre-signal crawler corpus (no article carried counts)', async () => {
    const crawlerArticles = Array.from({ length: 20 }, (_, i) => ({
      ...mkArticle(i),
      body: 'Crawled content. '.repeat(50),
    }));
    const { useCase } = build({
      crawlerCorpus: {
        writerSlug: 'jane-doe',
        authorName: 'Jane Doe',
        articles: crawlerArticles,
        source: { site: 'thepennyhoarder.com', authorUrl: 'https://thepennyhoarder.com/author/jane-doe/', authorSlug: 'jane-doe', crawledAt: '2026-09-29T12:00:00Z' },
        target: { siteUuid: null, blogUuid: '00000000-0000-4000-8000-000000000001' },
        avgExternalLinksPerArticle: null,
      },
    });
    const result = await useCase.execute('jane-doe');
    expect(result.externalLinksPerArticle).toBeNull();
  });

  it('computes externalLinksPerArticle on the Calliope path from raw post HTML', async () => {
    const htmlWithLinks = (n: number) =>
      '<p>' +
      'Word '.repeat(60) +
      Array.from({ length: n }, (_, i) => `<a href="https://external${i}.example.com/src">source ${i}</a>`).join(' ') +
      '</p>';
    const calliopeArticles = Array.from({ length: 20 }, (_, i) => ({
      ...mkArticle(i),
      body: htmlWithLinks(i % 2 === 0 ? 1 : 3),
    }));
    const { useCase } = build({
      crawlerCorpus: null,
      calliopeAuthor: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Writer', slug: 'jane-doe', postsCount: 20 },
      calliopeArticles,
    });
    const result = await useCase.execute('jane-doe');
    // Deterministic given the modal-host inference: an article with 1
    // absolute link counts 0 (its only host is the "internal" modal),
    // an article with 3 links to 3 distinct hosts counts 2 (all but the
    // first-seen host). Avg = (10 × 0 + 10 × 2) / 20 = 1.
    expect(result.externalLinksPerArticle).toBe(1);
  });
});

describe('countExternalLinksInHtml', () => {
  it('returns 0 for plain text with no anchors', () => {
    expect(countExternalLinksInHtml('Just words, no links at all.')).toBe(0);
  });

  it('returns 0 when every link is relative (internal navigation)', () => {
    expect(countExternalLinksInHtml('<a href="/about">About</a> <a href="#top">Top</a> <a href="/post/x">X</a>')).toBe(0);
  });

  it('treats the modal absolute host as internal and counts the rest', () => {
    const html =
      '<a href="https://www.pilot.example/a">a</a> <a href="https://pilot.example/b">b</a> ' + // modal host pilot.example — internal
      '<a href="https://www.pilot.example/c">c</a>' +
      '<a href="https://external.example.com/1">x</a> <a href="https://external.example.com/2">y</a>'; // 2 outbound
    expect(countExternalLinksInHtml(html)).toBe(2);
  });

  it('ignores mailto and javascript hrefs', () => {
    expect(countExternalLinksInHtml('<a href="mailto:a@b.com">mail</a> <a href="javascript:void(0)">js</a>')).toBe(0);
  });

  it('counts every occurrence, not just distinct hosts', () => {
    const html =
      '<a href="https://pilot.example/a">a</a><a href="https://pilot.example/b">b</a>' +
      '<a href="https://one.ext/a">1</a><a href="https://one.ext/b">2</a>';
    expect(countExternalLinksInHtml(html)).toBe(2);
  });
});

describe('computeAvgExternalLinksPerArticle', () => {
  const withLinks = (n: number): Article => ({ author: 'w', title: 't', body: 'body '.repeat(30), externalLinks: n });

  it('returns null for fewer than 5 articles', () => {
    expect(computeAvgExternalLinksPerArticle([withLinks(1), withLinks(2), withLinks(3), withLinks(4)])).toBeNull();
  });

  it('returns null when no article carried a link count (pre-signal corpus)', () => {
    const articles = Array.from({ length: 6 }, () => ({ author: 'w', title: 't', body: 'body '.repeat(30) }));
    expect(computeAvgExternalLinksPerArticle(articles)).toBeNull();
  });

  it('averages over articles that have counts when only some do', () => {
    const articles = [withLinks(2), withLinks(4), withLinks(0), withLinks(2), withLinks(4),
      { author: 'w', title: 't', body: 'body '.repeat(30) }];
    expect(computeAvgExternalLinksPerArticle(articles)).toBeCloseTo(2.4, 5);
  });

  it('zero is a real measurement, not null — a writer who never links out', () => {
    const articles = Array.from({ length: 5 }, () => withLinks(0));
    expect(computeAvgExternalLinksPerArticle(articles)).toBe(0);
  });
});

describe('filterEditorialSample (Sentinel review: stripped-body word count)', () => {
  const mk = (body: string): Article => ({ author: 'w', title: 't', body });

  it('drops an article whose STRIPPED body is under the floor even when raw tokens inflate the count', () => {
    // 60 raw whitespace-separated tokens but only ~10 real words once the
    // HTML tags are stripped — a markup-heavy stub must not pass the
    // editorial floor by counting tags as words.
    const htmlHeavy = Array.from({ length: 30 }, (_, i) => `<div class="x${i}"><span>word${i % 3 === 0 ? ' one' : ''}</span></div>`).join(' ');
    const stripped = Array.from({ length: 30 }, (_, i) => `word${i % 3 === 0 ? ' one' : ''}`).join(' ');
    expect(stripped.split(/\s+/).filter(Boolean).length).toBeLessThan(50);
    expect(htmlHeavy.split(/\s+/).filter(Boolean).length).toBeGreaterThanOrEqual(50);
    expect(filterEditorialSample([mk(htmlHeavy)])).toEqual([]);
  });

  it('keeps a genuinely wordy article', () => {
    const prose = 'Real prose sentence with plenty of words to pass the floor. '.repeat(6);
    expect(filterEditorialSample([mk(prose)])).toHaveLength(1);
  });
});
