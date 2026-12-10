/* eslint-disable @typescript-eslint/unbound-method -- well-known false positive: expect(mock.method).toHaveBeenCalled() references the method without calling it, which this rule can't distinguish from a real unbound-`this` bug on a jest mock. */
import { BadRequestException } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { ClientRegistry } from '../../../client-configs/application/client-registry.service';
import { ClientSettings } from '../../../client-configs/application/client-settings.service';
import type { AppConfigService } from '../../../config/app-config.service';
import { WriterNotFoundError } from '../../../writer-directory/domain/errors/writer-directory.error';
import type { WriterDirectoryPort } from '../../../writer-directory/domain/ports/writer-directory.port';
import type { ArticlePayload } from '../../domain/article-payload';
import type { ContentPublishPort, StoredArticle } from '../../domain/ports/content-publish.port';
import type { GeneratedArticleRecorder } from '../../infrastructure/prisma-generated-article.recorder';
import { PublishDraftUseCase, type PublishDraftInput } from './publish-draft.use-case';

const BLOG = 'blog-1';
const AUTHOR = '22222222-2222-4222-8222-222222222222';

const input = (over: Partial<PublishDraftInput> = {}): PublishDraftInput => ({
  writerSlug: 'jane-doe',
  title: 'A real title',
  excerpt: 'A real excerpt',
  body: '# A real title\n\nFirst paragraph with a [source](https://example.com).\n\n- one\n- two',
  metadata: { metaDescription: 'Meta.', tags: ['GTA 6', 'Gaming'] },
  blogUuid: BLOG,
  ...over,
});

/** A content service that stores whatever it is sent, so read-back matches unless a test tampers with it. */
function setup(opts: { tamper?: (a: StoredArticle) => StoredArticle; author?: boolean } = {}) {
  const stored = new Map<string, StoredArticle>();
  const publisher: jest.Mocked<ContentPublishPort> = {
    createArticle: jest.fn((_blog: string, p: ArticlePayload) => {
      const article: StoredArticle = {
        id: p.id,
        title: p.title,
        slug: p.slug ?? 'derived-slug',
        excerpt: p.excerpt ?? null,
        content: JSON.parse(JSON.stringify(p.content)),
        status: p.status,
        categoryId: p.categoryId ?? null,
        tagIds: [...(p.tagIds ?? [])],
      };
      stored.set(p.id, article);
      return Promise.resolve(article);
    }),
    getArticle: jest.fn((_blog: string, id: string) => {
      const a = stored.get(id) ?? null;
      return Promise.resolve(a && opts.tamper ? opts.tamper(a) : a);
    }),
    listCategories: jest.fn(),
    listTags: jest.fn((_blog: string) => Promise.resolve([{ id: 'tag-gta', name: 'GTA 6', slug: 'gta-6' }])),
    createTag: jest.fn((_blog: string, name: string) => Promise.resolve({ id: `new-${name.toLowerCase()}`, name, slug: name.toLowerCase() })),
    listArticles: jest.fn(),
  };
  const directory: WriterDirectoryPort = {
    findAuthorBySlug: jest.fn(() =>
      Promise.resolve(opts.author === false ? null : { uuid: AUTHOR, name: 'Jane Doe', slug: 'jane-doe', postsCount: 9 }),
    ),
    listRecentArticlesWithContent: jest.fn(),
    listRecentArticlesSiteWide: jest.fn(),
  };
  const recorder = { record: jest.fn(() => Promise.resolve(true)) } as unknown as GeneratedArticleRecorder;
  const registry = { findByBlogUuid: jest.fn(() => Promise.resolve({ tenantId: 'org-a', blogUuid: BLOG })), find: jest.fn() };
  const settings = { runAs: jest.fn((_k: string, fn: () => Promise<unknown>) => fn()) };
  const moduleRef = {
    get: jest.fn((token: unknown) => (token === ClientRegistry ? registry : token === ClientSettings ? settings : null)),
  } as unknown as ModuleRef;
  const config = { calliope: { defaultBlogId: undefined } } as unknown as AppConfigService;
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const useCase = new PublishDraftUseCase(directory, publisher, config, logger as never, recorder, moduleRef);
  return { useCase, publisher, recorder };
}

describe('PublishDraftUseCase', () => {
  it('writes a DRAFT article (content as blocks, matched + created tags) and verifies the read-back', async () => {
    const { useCase, publisher, recorder } = setup();
    const result = await useCase.execute(input());

    const [blog, payload] = publisher.createArticle.mock.calls[0];
    expect(blog).toBe(BLOG);
    expect(payload).toMatchObject({
      title: 'A real title',
      excerpt: 'A real excerpt',
      authorId: AUTHOR,
      status: 'DRAFT',
      seo: { socialDescription: 'Meta.' },
      tagIds: ['tag-gta', 'new-gaming'],
    });
    // The duplicate leading "# A real title" H1 is stripped; the body becomes blocks.
    expect(payload.content[0]).toEqual({ type: 'paragraph', data: { text: 'First paragraph with a [source](https://example.com).' } });
    expect(publisher.createTag).toHaveBeenCalledWith(BLOG, 'Gaming');
    expect(result).toMatchObject({ articleId: payload.id, requestedPublished: false, readBackMatched: true, mismatches: [] });
    expect(result.warnings).toContain('created 1 new tag(s) on the blog: Gaming');
    expect(JSON.parse(result.payload!)).toEqual(JSON.parse(JSON.stringify(payload)));
    expect(recorder.record).toHaveBeenCalledWith(payload.id, 'org-a');
  });

  it('refuses a held draft before any write', async () => {
    const { useCase, publisher } = setup();
    await expect(useCase.execute(input({ holds: ['plagiarism-fail'] }))).rejects.toThrow(/draft is held \(plagiarism-fail\)/);
    expect(publisher.createArticle).not.toHaveBeenCalled();
  });

  it('refuses to publish without a complete cover image, and publishes with one', async () => {
    const { useCase, publisher } = setup();
    await expect(useCase.execute(input({ publish: true, coverImage: { url: 'https://img.test/a.jpg' } }))).rejects.toThrow(
      /publishing needs a cover image with url, alt text, width and height/,
    );
    expect(publisher.createArticle).not.toHaveBeenCalled();

    const ok = await useCase.execute(
      input({ publish: true, coverImage: { url: 'https://img.test/a.jpg', alt: 'Alt', width: 1200, height: 630 } }),
    );
    expect(publisher.createArticle.mock.calls[0][1]).toMatchObject({ status: 'PUBLISHED', coverImage: { alt: 'Alt', width: 1200 } });
    expect(ok.requestedPublished).toBe(true);
  });

  it('reports read-back mismatches instead of claiming success', async () => {
    const { useCase } = setup({ tamper: (a) => ({ ...a, title: 'Edited by someone', status: 'PUBLISHED' }) });
    const result = await useCase.execute(input());
    expect(result.readBackMatched).toBe(false);
    expect(result.mismatches).toEqual(
      expect.arrayContaining([expect.stringMatching(/^title mismatch/), expect.stringMatching(/^status mismatch/)]),
    );
  });

  it('uses picked tag ids verbatim and never creates tags then', async () => {
    const { useCase, publisher } = setup();
    await useCase.execute(input({ tagIds: ['33333333-3333-4333-8333-333333333333'] }));
    expect(publisher.createArticle.mock.calls[0][1].tagIds).toEqual(['33333333-3333-4333-8333-333333333333']);
    expect(publisher.listTags).not.toHaveBeenCalled();
    expect(publisher.createTag).not.toHaveBeenCalled();
  });

  it('derives an empty excerpt from the body, with a warning', async () => {
    const { useCase, publisher } = setup();
    const result = await useCase.execute(input({ excerpt: '  ' }));
    expect(publisher.createArticle.mock.calls[0][1].excerpt).toMatch(/^First paragraph with a source/);
    expect(result.warnings[0]).toMatch(/excerpt was empty/);
  });

  it('ships an operator raw payload, but not one that contradicts the publish flag', async () => {
    const { useCase, publisher } = setup();
    const raw = { title: 'Hand edited', authorId: AUTHOR, content: [{ type: 'paragraph', data: { text: 'x' } }], status: 'DRAFT' };
    const result = await useCase.execute(input({ payloadOverride: raw }));
    expect(publisher.createArticle.mock.calls[0][1]).toMatchObject({ title: 'Hand edited', status: 'DRAFT' });
    expect(result.readBackMatched).toBe(true);
    await expect(useCase.execute(input({ payloadOverride: raw, publish: true }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fails clearly for an unknown writer', async () => {
    await expect(setup({ author: false }).useCase.execute(input())).rejects.toBeInstanceOf(WriterNotFoundError);
  });

  it('previews the exact payload without writing or creating tags', async () => {
    const { useCase, publisher } = setup();
    const preview = await useCase.preview(input());
    expect(publisher.createArticle).not.toHaveBeenCalled();
    expect(publisher.createTag).not.toHaveBeenCalled();
    expect(JSON.parse(preview.payload)).toMatchObject({ title: 'A real title', tagIds: ['tag-gta'] });
    expect(preview.warnings).toContain('1 tag(s) do not exist yet and will be created on ship: Gaming');
  });
});
