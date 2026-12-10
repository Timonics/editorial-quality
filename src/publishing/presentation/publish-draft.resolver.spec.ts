import type { ModuleRef } from '@nestjs/core';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/principal';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { ClientSettings } from '../../client-configs/application/client-settings.service';
import { DraftJobStatus } from '../../drafting/presentation/graphql/draft-job.type';
import type { DraftArticleUseCase } from '../../drafting/application/use-cases/draft-article.use-case';
import type { DraftJob } from '../../drafting/infrastructure/draft-job.store';
import type { PublishDraftUseCase } from '../application/use-cases/publish-draft.use-case';
import type { ContentPublishPort } from '../domain/ports/content-publish.port';
import type { ShipFolderStore } from '../infrastructure/ship-folder/ship-folder.store';
import { assertShipFolderJobId } from '../infrastructure/ship-folder/ship-folder.store';
import { PublishDraftResolver } from './publish-draft.resolver';

const OWN_BLOG = '11111111-2222-4333-8444-555555555555';
const OTHER_BLOG = '99999999-2222-4333-8444-555555555555';
const principalOf = (orgId: string): Principal => ({
  subjectId: 'user-1',
  orgId,
  role: 'MEMBER',
  scopes: [],
  tokenType: 'user',
  expiresAt: new Date(Date.now() + 60_000),
});
/** tenant-a owns client "acme" (OWN_BLOG); tenant-b owns "globex" (OTHER_BLOG). */
const P = principalOf('tenant-a');
const clients = [
  { clientKey: 'acme', tenantId: 'tenant-a', blogUuid: OWN_BLOG },
  { clientKey: 'globex', tenantId: 'tenant-b', blogUuid: OTHER_BLOG },
];

function completedJob(overrides: Partial<DraftJob> = {}): DraftJob {
  return {
    jobId: 'job-1',
    status: DraftJobStatus.COMPLETED,
    title: 'A real title',
    excerpt: 'A real excerpt',
    body: 'A real body.',
    metadata: { metaDescription: 'meta', tags: ['celebrity'] },
    holds: [],
    blogUuid: OWN_BLOG,
    ...overrides,
  } as DraftJob;
}

function buildResolver(job: DraftJob | null = null) {
  const draftArticle = { status: jest.fn().mockReturnValue(job) };
  const publisher = {
    execute: jest.fn().mockResolvedValue({ articleId: 'art-1', requestedPublished: false, readBackMatched: true, mismatches: [], warnings: [], payload: '{}', payloadSentAt: new Date() }),
    preview: jest.fn().mockResolvedValue({ payload: '{"title":"A"}', warnings: [] }),
  };
  const content = {
    listCategories: jest.fn().mockResolvedValue([{ id: 'cat-1', name: 'News', slug: 'news' }]),
    listTags: jest.fn().mockResolvedValue([{ id: 'tag-1', name: 'GTA 6', slug: 'gta-6' }]),
    listArticles: jest.fn().mockResolvedValue([{ id: 'a1', title: 'T', slug: 't', excerpt: null, status: 'PUBLISHED', publishedAt: null, categoryId: null, tags: ['x'] }]),
  };
  const registry = {
    find: jest.fn((key: string) => Promise.resolve(clients.find((c) => c.clientKey === key) ?? null)),
    findByBlogUuid: jest.fn((blog: string) => Promise.resolve(clients.find((c) => c.blogUuid === blog) ?? null)),
  };
  const settings = { runAs: jest.fn((_key: string, fn: () => Promise<unknown>) => fn()) };
  const shipFolders = {
    list: jest.fn().mockResolvedValue([{ jobId: 'bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf', status: 'COMPLETED', writerSlug: 'michael', title: 'T', excerpt: null, fileName: 'x.md', updatedAt: 1 }]),
    read: jest.fn((jobId: string) => {
      assertShipFolderJobId(jobId);
      return Promise.reject(new Error(`No reviewed draft at ~/.eq-ce/ship/${jobId}.md`));
    }),
  };
  const moduleRef = {
    get: jest.fn((token: unknown) => (token === ClientRegistry ? registry : token === ClientSettings ? settings : null)),
  } as unknown as ModuleRef;
  const resolver = new PublishDraftResolver(
    draftArticle as unknown as DraftArticleUseCase,
    publisher as unknown as PublishDraftUseCase,
    content as unknown as ContentPublishPort,
    shipFolders as unknown as ShipFolderStore,
    moduleRef,
  );
  return { resolver, publisher, content, settings };
}

describe('PublishDraftResolver pick-lists', () => {
  it("reads the caller's own client blog, inside that client's context", async () => {
    const { resolver, content, settings } = buildResolver();
    expect(await resolver.blogCategories('acme', P)).toEqual([{ id: 'cat-1', name: 'News', slug: 'news' }]);
    expect(content.listCategories).toHaveBeenCalledWith(OWN_BLOG);
    expect(settings.runAs).toHaveBeenCalledWith('acme', expect.any(Function));
    await resolver.blogTags('acme', P);
    expect(content.listTags).toHaveBeenCalledWith(OWN_BLOG);
    await resolver.blogArticles('acme', P, 'cat-1', 10);
    expect(content.listArticles).toHaveBeenCalledWith(OWN_BLOG, { categoryId: 'cat-1', limit: 10 });
  });

  it.each([
    ['blogCategories', (r: PublishDraftResolver) => r.blogCategories('globex', P)],
    ['blogTags', (r: PublishDraftResolver) => r.blogTags('globex', P)],
    ['blogArticles', (r: PublishDraftResolver) => r.blogArticles('globex', P)],
    ['unknown client', (r: PublishDraftResolver) => r.blogTags('ghost', P)],
  ])("%s: another organization's (or an unknown) client is not configured, and nothing is read", async (_name, call) => {
    const { resolver, content } = buildResolver();
    await expect(call(resolver)).rejects.toBeInstanceOf(NotFoundException);
    expect(content.listCategories).not.toHaveBeenCalled();
    expect(content.listTags).not.toHaveBeenCalled();
    expect(content.listArticles).not.toHaveBeenCalled();
  });
});

describe('PublishDraftResolver.publishDraft', () => {
  it("publishes the caller's COMPLETED job into its own blog", async () => {
    const { resolver, publisher } = buildResolver(completedJob());
    await resolver.publishDraft('job-1', 'jane-doe', P, 'cat-1', 'my-slug', { url: 'https://img.test/a.jpg' }, ['tag-1'], true);
    expect(publisher.execute).toHaveBeenCalledWith({
      writerSlug: 'jane-doe',
      title: 'A real title',
      excerpt: 'A real excerpt',
      body: 'A real body.',
      metadata: { metaDescription: 'meta', tags: ['celebrity'] },
      holds: [],
      categoryId: 'cat-1',
      slug: 'my-slug',
      coverImage: { url: 'https://img.test/a.jpg' },
      tagIds: ['tag-1'],
      blogUuid: OWN_BLOG,
      publish: true,
    });
  });

  it("answers another organization's job like a missing one — before revealing its status", async () => {
    const { resolver, publisher } = buildResolver(completedJob({ blogUuid: OTHER_BLOG, status: DraftJobStatus.DRAFTING }));
    await expect(resolver.publishDraft('job-1', 'w', P)).rejects.toBeInstanceOf(NotFoundException);
    const missing = buildResolver(null);
    await expect(missing.resolver.publishDraft('job-1', 'w', P)).rejects.toBeInstanceOf(NotFoundException);
    expect(publisher.execute).not.toHaveBeenCalled();
  });

  it('refuses a job that is not COMPLETED yet', async () => {
    const { resolver } = buildResolver(completedJob({ status: DraftJobStatus.DRAFTING, title: null, body: null }));
    await expect(resolver.publishDraft('job-1', 'w', P)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PublishDraftResolver.publishPreview', () => {
  const draft = { writerSlug: 'w', title: 'T', excerpt: 'E', body: 'B', metaDescription: 'M', tags: [] };

  it("previews against the caller's client blog", async () => {
    const { resolver, publisher } = buildResolver();
    const result = await resolver.publishPreview(draft, 'acme', P, undefined, 'a-slug');
    expect(publisher.preview).toHaveBeenCalledWith(expect.objectContaining({ blogUuid: OWN_BLOG, clientKey: 'acme', slug: 'a-slug' }));
    expect(result.payload).toBe('{"title":"A"}');
  });

  it("refuses another organization's client", async () => {
    const { resolver, publisher } = buildResolver();
    await expect(resolver.publishPreview(draft, 'globex', P)).rejects.toBeInstanceOf(NotFoundException);
    expect(publisher.preview).not.toHaveBeenCalled();
  });
});

describe('PublishDraftResolver ship folder', () => {
  it('lists reviewed drafts with a shippable flag, and guards the file name', async () => {
    const { resolver } = buildResolver();
    expect((await resolver.shipFolderDrafts())[0]).toMatchObject({ status: 'COMPLETED', shippable: true });
    await expect(resolver.shipFolderDraft('../../etc/passwd')).rejects.toBeInstanceOf(BadRequestException);
    await expect(resolver.shipFolderDraft('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundException);
  });
});
