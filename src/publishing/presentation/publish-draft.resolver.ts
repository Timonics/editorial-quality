import { BadRequestException, Inject, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentPrincipal } from '@timonics/auth-guard';
import { PinoLogger } from 'nestjs-pino';
import type { Principal } from '../../auth/principal';
import { assertBlogInTenant, assertClientInTenant } from '../../client-configs/application/assert-client';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { runAsClient } from '../../client-configs/application/run-as-client';
import type { ClientConfigRecord } from '../../client-configs/domain/client-config.types';
import { DraftArticleUseCase } from '../../drafting/application/use-cases/draft-article.use-case';
import { DraftJobStatus } from '../../drafting/presentation/graphql/draft-job.type';
import { PublishDraftUseCase } from '../application/use-cases/publish-draft.use-case';
import { CONTENT_PUBLISH_PORT, type ContentPublishPort } from '../domain/ports/content-publish.port';
import { ShipFolderStore } from '../infrastructure/ship-folder/ship-folder.store';
import { PublishDraftResultType } from './graphql/publish-draft-result.type';
import {
  BlogArticleType,
  BlogTaxonomyType,
  CoverImageInputType,
  PublishPreviewDraftInput,
  PublishPreviewType,
} from './graphql/publishing.types';
import { ShipFolderDraftType } from './graphql/ship-folder-draft.type';
import { ShipFolderDraftListItemType } from './graphql/ship-folder-draft-list-item.type';

/** GraphQL input objects have a null prototype; copy to a plain object before handing them on. */
const plain = <T extends object>(input: T | null | undefined): T | undefined => (input ? { ...input } : undefined);

/**
 * Ship surface: pick-lists from the client's Calliope blog, a payload
 * preview, and the publish itself. Everything is scoped to the caller's
 * organization (the Cerberus `org` on the token): a clientKey or blog must
 * belong to one of its clients — anything else answers "not configured".
 */
@Resolver(() => PublishDraftResultType)
export class PublishDraftResolver {
  constructor(
    private readonly draftArticle: DraftArticleUseCase,
    private readonly publisher: PublishDraftUseCase,
    @Inject(CONTENT_PUBLISH_PORT) private readonly content: ContentPublishPort,
    private readonly shipFolders: ShipFolderStore,
    /** Lazy ClientRegistry lookup, so PublishingModule needs no import edge to ClientConfigsModule. */
    private readonly moduleRef?: ModuleRef,
    @Optional() private readonly logger?: PinoLogger,
  ) {}

  private registryProvider: ClientRegistry | null | undefined;

  private registry(): ClientRegistry {
    if (this.registryProvider === undefined) {
      try {
        this.registryProvider = this.moduleRef?.get(ClientRegistry, { strict: false }) ?? null;
      } catch (e) {
        this.logger?.warn({ err: (e as Error).message }, 'ClientRegistry lookup failed; every tenant-scoped ship call will be refused');
        this.registryProvider = null;
      }
    }
    // Fails closed: without the registry no tenant check is possible.
    if (!this.registryProvider) throw new NotFoundException('Client registry unavailable; cannot check tenancy');
    return this.registryProvider;
  }

  /** Read the client's blog inside its own context (its Cerberus app), after the tenant check. */
  private async inClient<T>(principal: Principal, clientKey: string, fn: (client: ClientConfigRecord) => Promise<T>): Promise<T> {
    const client = await assertClientInTenant(this.registry(), principal.orgId, clientKey);
    return runAsClient(this.moduleRef, clientKey, () => fn(client));
  }

  @Query(() => [BlogTaxonomyType], { description: "The categories of one of your clients' blogs — the ship dialog's category pick-list." })
  blogCategories(
    @Args('clientKey', { description: 'The client whose blog to read.' }) clientKey: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<BlogTaxonomyType[]> {
    return this.inClient(principal, clientKey, (c) => this.content.listCategories(c.blogUuid));
  }

  @Query(() => [BlogTaxonomyType], { description: "The tags of one of your clients' blogs — the ship dialog's tag pick-list." })
  blogTags(
    @Args('clientKey', { description: 'The client whose blog to read.' }) clientKey: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<BlogTaxonomyType[]> {
    return this.inClient(principal, clientKey, (c) => this.content.listTags(c.blogUuid));
  }

  @Query(() => [BlogArticleType], { description: "Recent articles on one of your clients' blogs, newest first (any status)." })
  blogArticles(
    @Args('clientKey', { description: 'The client whose blog to read.' }) clientKey: string,
    @CurrentPrincipal() principal: Principal,
    @Args('categoryId', { type: () => String, nullable: true, description: 'Only articles in this category.' })
    categoryId?: string,
    @Args('limit', { type: () => Int, nullable: true, description: 'Max articles (default and hard cap 100).' })
    limit?: number,
  ): Promise<BlogArticleType[]> {
    return this.inClient(principal, clientKey, (c) =>
      this.content.listArticles(c.blogUuid, { categoryId, limit }).then((rows) => rows.map((r) => ({ ...r, tags: [...r.tags] }))),
    );
  }

  @Query(() => PublishPreviewType, {
    description:
      'The exact create-article body a ship would send to Calliope for this draft and these ship options — ' +
      'run through the real assembly, without writing anything (tags that would be created are only listed).',
  })
  async publishPreview(
    @Args('draft', { type: () => PublishPreviewDraftInput }) draft: PublishPreviewDraftInput,
    @Args('clientKey', { description: 'The client whose blog the ship would target.' }) clientKey: string,
    @CurrentPrincipal() principal: Principal,
    @Args('categoryId', { type: () => String, nullable: true }) categoryId?: string,
    @Args('slug', { type: () => String, nullable: true }) slug?: string,
    @Args('coverImage', { type: () => CoverImageInputType, nullable: true }) coverImage?: CoverImageInputType,
    @Args('tagIds', { type: () => [String], nullable: true }) tagIds?: string[],
    @Args('publish', { type: () => Boolean, nullable: true, description: 'Preview a publish (status PUBLISHED) instead of a draft.' })
    publish?: boolean,
  ): Promise<PublishPreviewType> {
    const client = await assertClientInTenant(this.registry(), principal.orgId, clientKey);
    return this.publisher.preview({
      writerSlug: draft.writerSlug,
      title: draft.title,
      excerpt: draft.excerpt,
      body: draft.body,
      metadata: { metaDescription: draft.metaDescription, tags: draft.tags },
      categoryId: categoryId || undefined,
      slug: slug || undefined,
      coverImage: plain(coverImage),
      tagIds,
      blogUuid: client.blogUuid,
      clientKey,
      publish: publish ?? undefined,
    });
  }

  @Query(() => [ShipFolderDraftListItemType], {
    description:
      'Reviewed drafts in ~/.eq-ce/ship (newest first). ' +
      'Each row is one <jobId>.md the operator reviewed and fixed offline; only COMPLETED rows ship.',
  })
  async shipFolderDrafts(): Promise<ShipFolderDraftListItemType[]> {
    const rows = await this.shipFolders.list();
    return rows.map((r) => ({ ...r, shippable: r.status === 'COMPLETED' }));
  }

  @Query(() => ShipFolderDraftType, {
    description:
      'Full parse of one ~/.eq-ce/ship/<jobId>.md file. The actual ship re-reads ' +
      'the file server-side (eq-ce ship-folder), so the file stays the source of truth.',
  })
  async shipFolderDraft(
    @Args('jobId', { description: 'The draft job uuid (== the file name without .md).' }) jobId: string,
  ): Promise<ShipFolderDraftType> {
    let file;
    try {
      file = await this.shipFolders.read(jobId);
    } catch (e) {
      const message = (e as Error).message;
      if (message.includes('is not a draft job uuid')) throw new BadRequestException(message);
      throw new NotFoundException(message);
    }
    return {
      jobId: file.jobId ?? jobId,
      status: file.status ?? 'UNKNOWN',
      writerSlug: file.writerSlug,
      title: file.title,
      excerpt: file.excerpt,
      metaDescription: file.metaDescription,
      tags: file.tags,
      body: file.body,
    };
  }

  @Mutation(() => PublishDraftResultType, {
    description:
      "Writes a COMPLETED draft job into its blog on Calliope — a DRAFT article by default, PUBLISHED when " +
      '`publish: true` (which needs a complete cover image) — then reads it back to verify the write landed exactly. ' +
      'The job must be one of your organization\'s and COMPLETED (see startDraftArticle/draftStatus).',
  })
  async publishDraft(
    @Args('jobId', { description: 'A jobId returned by startDraftArticle, whose draftStatus is COMPLETED.' }) jobId: string,
    @Args('writerSlug', { description: "The writer the draft was started for (author id or name slug) — the article's author." })
    writerSlug: string,
    @CurrentPrincipal() principal: Principal,
    @Args('categoryId', { type: () => String, nullable: true, description: 'A category id from blogCategories. Omit for an uncategorized article.' })
    categoryId?: string,
    @Args('slug', { type: () => String, nullable: true, description: 'URL slug (one segment). Omit and Calliope derives one from the title.' })
    slug?: string,
    @Args('coverImage', { type: () => CoverImageInputType, nullable: true }) coverImage?: CoverImageInputType,
    @Args('tagIds', {
      type: () => [String],
      nullable: true,
      description: "Tag ids from blogTags. When given they replace the draft's tag names (which are otherwise matched or created).",
    })
    tagIds?: string[],
    @Args('publish', { type: () => Boolean, nullable: true, description: 'Publish immediately instead of leaving a draft. Explicit opt-in.' })
    publish?: boolean,
  ): Promise<PublishDraftResultType> {
    const job = this.draftArticle.status(jobId);
    // Security: only the caller's own organization's job, into its own blog. A job
    // with no blog (started outside the API) cannot be tenant-checked.
    if (!job || !job.blogUuid) throw new NotFoundException(`No draft job found with id "${jobId}".`);
    await assertBlogInTenant(this.registry(), principal.orgId, job.blogUuid);
    if (job.status !== DraftJobStatus.COMPLETED || !job.title || !job.body || !job.metadata) {
      throw new BadRequestException(`Draft job "${jobId}" is not COMPLETED yet (status: ${job.status}) — nothing to publish.`);
    }

    return this.publisher.execute({
      writerSlug,
      title: job.title,
      excerpt: job.excerpt ?? '',
      body: job.body,
      metadata: job.metadata,
      holds: job.holds,
      categoryId: categoryId || undefined,
      slug: slug || undefined,
      coverImage: plain(coverImage),
      tagIds,
      blogUuid: job.blogUuid,
      publish: publish ?? undefined,
    });
  }
}
