import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';
import { ContentServiceNotConfiguredError } from '../../../calliope/calliope.errors';
import { ClientRegistry } from '../../../client-configs/application/client-registry.service';
import { runAsClient } from '../../../client-configs/application/run-as-client';
import { AppConfigService } from '../../../config/app-config.service';
import { UnknownClientKeyError } from '../../../config/domain/client-not-configured.error';
import { markdownToBlocks, type ContentBlock } from '../../../content/domain/content-blocks';
import { stripLeadingDuplicateH1 } from '../../../drafting/domain/drafting-prompts';
import { stripMarkdown } from '../../../scoring/domain/strip-markdown';
import { WriterNotFoundError } from '../../../writer-directory/domain/errors/writer-directory.error';
import { WRITER_DIRECTORY_PORT, type WriterDirectoryPort } from '../../../writer-directory/domain/ports/writer-directory.port';
import {
  ARTICLE_LIMITS,
  ArticlePayloadError,
  buildCoverImage,
  estimateReadingMinutes,
  normalizeSlug,
  parseArticlePayloadOverride,
  type ArticlePayload,
  type CoverImageInput,
} from '../../domain/article-payload';
import { CONTENT_PUBLISH_PORT, type ContentPublishPort, type StoredArticle } from '../../domain/ports/content-publish.port';
import { findBlockingHolds } from '../../domain/ship-blocking-holds';
import { GeneratedArticleRecorder } from '../../infrastructure/prisma-generated-article.recorder';

export interface PublishDraftInput {
  /** The writer: a Calliope author id, or the author's name as a slug (e.g. "jane-doe"). */
  readonly writerSlug: string;
  readonly title: string;
  readonly excerpt: string;
  /** Markdown, as produced by the drafting pipeline — converted to Calliope content blocks. */
  readonly body: string;
  readonly metadata: { readonly metaDescription: string; readonly tags: string[] };
  /**
   * Calliope tag ids picked in the ship dialog. When given they REPLACE the
   * draft's tag names; otherwise each tag name is matched to an existing tag
   * (case-insensitive, by name or slug) and missing ones are created on ship.
   */
  readonly tagIds?: string[];
  /** A Calliope category id (an article has at most one). Omit for an uncategorized article. */
  readonly categoryId?: string;
  /** URL slug (one segment, e.g. "gta-6-preload-guide"). Omit and Calliope derives one from the title. */
  readonly slug?: string;
  /** The cover image, as a plain image URL plus whatever details are known. Publishing needs url, alt, width and height. */
  readonly coverImage?: CoverImageInput;
  /** Ship-stopper holds from the draft job record — any blocking hold refuses the ship before any write. */
  readonly holds?: readonly string[];
  /**
   * Operator-edited raw create-article body (the ship dialog's "Raw payload"
   * view / `eq-ce ship --payload-override`). When set it REPLACES the built
   * payload on the wire; holds still gate, and the read-back verifies against it.
   */
  readonly payloadOverride?: unknown;
  /** The blog to write to. Falls back to the clientKey's blog, then CALLIOPE_BLOG_ID (CLI). */
  readonly blogUuid?: string;
  /** Used only to find the blog when blogUuid is absent; an unknown key fails the ship. */
  readonly clientKey?: string;
  /** Publish immediately instead of leaving a DRAFT. Explicit opt-in — a draft is the default. */
  readonly publish?: boolean;
}

export interface PublishDraftResult {
  /** The Calliope article id. */
  readonly articleId: string;
  /** What the ship REQUESTED (true = PUBLISHED). Whether that is what Calliope holds is readBackMatched's job. */
  readonly requestedPublished: boolean;
  /** false means the write-then-read-back check found a real discrepancy — see mismatches. Never silently reported as success. */
  readonly readBackMatched: boolean;
  readonly mismatches: string[];
  /** Informational auto-fixes applied at ship time (e.g. an excerpt derived from the body, tags created). */
  readonly warnings: string[];
  /** The exact JSON body sent to Calliope's create-article endpoint. */
  readonly payload: string | null;
  readonly payloadSentAt: Date | null;
}

interface Assembled {
  readonly blogId: string;
  readonly payload: ArticlePayload;
  readonly warnings: string[];
  /** Tag names that do not exist yet — created on ship, only listed in a preview. */
  readonly tagsToCreate: string[];
}

/**
 * Writes a finished draft into the client's Calliope blog as an Article —
 * DRAFT by default, PUBLISHED only on explicit request — then reads it back
 * and compares field by field (title, excerpt, slug, content blocks,
 * category, tags, status). A mismatch is reported, never hidden.
 */
@Injectable()
export class PublishDraftUseCase {
  constructor(
    @Inject(WRITER_DIRECTORY_PORT) private readonly writerDirectory: WriterDirectoryPort,
    @Inject(CONTENT_PUBLISH_PORT) private readonly publisher: ContentPublishPort,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
    @Optional() private readonly recorder?: GeneratedArticleRecorder,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.logger.setContext(PublishDraftUseCase.name);
  }

  execute(input: PublishDraftInput): Promise<PublishDraftResult> {
    return runAsClient(this.moduleRef, { clientKey: input.clientKey, blogUuid: input.blogUuid }, () => this.executeInClient(input));
  }

  /** The payload a ship would send, without writing anything (no tags are created either). */
  preview(input: PublishDraftInput): Promise<{ payload: string; warnings: string[] }> {
    return runAsClient(this.moduleRef, { clientKey: input.clientKey, blogUuid: input.blogUuid }, async () => {
      const assembled = await this.assemble(input, { createTags: false });
      return { payload: JSON.stringify(assembled.payload), warnings: assembled.warnings };
    });
  }

  private async executeInClient(input: PublishDraftInput): Promise<PublishDraftResult> {
    const blockingHolds = findBlockingHolds(input.holds);
    if (blockingHolds.length > 0) {
      throw new BadRequestException(
        `publish-draft: draft is held (${blockingHolds.join(', ')}): the drafting pipeline flagged a ship-stopper ` +
          'issue that needs human resolution before this article can ship. Fix the draft and re-run the pipeline ' +
          '(or clear the hold deliberately after manual review), then ship again.',
      );
    }

    const assembled = await this.assemble(input, { createTags: true });
    let payload = assembled.payload;
    if (input.payloadOverride !== undefined) {
      try {
        payload = parseArticlePayloadOverride(input.payloadOverride, payload.id);
      } catch (e) {
        throw new BadRequestException(`publish-draft: ${(e as Error).message}`);
      }
      if (input.publish !== undefined && (payload.status === 'PUBLISHED') !== input.publish) {
        throw new BadRequestException(
          `publish-draft: payload override status (${payload.status}) conflicts with the publish flag ` +
            `(${input.publish ? 'PUBLISHED' : 'DRAFT'}). Align them, or leave the flag unset so the raw status decides.`,
        );
      }
      assembled.warnings.push('shipped an operator-edited raw payload (holds still enforced; read-back checks the edited values)');
    }

    const payloadSentAt = new Date();
    const created = await this.publisher.createArticle(assembled.blogId, payload);

    const mismatches: string[] = [];
    let readBack: StoredArticle | null = null;
    try {
      readBack = await this.publisher.getArticle(assembled.blogId, created.id);
    } catch (error) {
      mismatches.push(`The read-back check could not run (${(error as Error).message}); verify the article in Calliope.`);
    }
    if (mismatches.length === 0) mismatches.push(...compare(payload, readBack));

    await this.recordGenerated(created.id, assembled.blogId, assembled.warnings);

    if (mismatches.length > 0) {
      this.logger.error({ writerSlug: input.writerSlug, articleId: created.id, mismatches }, 'Calliope write-back read-back verification FAILED');
    } else {
      this.logger.info({ writerSlug: input.writerSlug, articleId: created.id }, 'Calliope write-back verified: read-back matches');
    }

    return {
      articleId: created.id,
      requestedPublished: payload.status === 'PUBLISHED',
      readBackMatched: mismatches.length === 0,
      mismatches,
      warnings: assembled.warnings,
      payload: JSON.stringify(payload),
      payloadSentAt,
    };
  }

  private async assemble(input: PublishDraftInput, opts: { createTags: boolean }): Promise<Assembled> {
    const blogId = await this.resolveBlogId(input);
    const author = await this.writerDirectory.findAuthorBySlug(input.writerSlug);
    if (!author) throw new WriterNotFoundError(input.writerSlug);

    const warnings: string[] = [];
    const body = stripLeadingDuplicateH1(input.body, input.title);
    let content: ContentBlock[];
    try {
      content = markdownToBlocks(body);
    } catch (e) {
      throw new BadRequestException(`publish-draft: ${(e as Error).message}`);
    }
    const plain = stripMarkdown(body).replace(/\s+/g, ' ').trim();

    let excerpt = input.excerpt.trim();
    if (!excerpt) {
      excerpt = plain.slice(0, 200);
      warnings.push(`excerpt was empty; auto-derived from the body (${excerpt.length} chars): "${excerpt.slice(0, 50)}${excerpt.length > 50 ? '...' : ''}"`);
    }
    if (excerpt.length > ARTICLE_LIMITS.excerpt) {
      excerpt = excerpt.slice(0, ARTICLE_LIMITS.excerpt);
      warnings.push(`excerpt was longer than ${ARTICLE_LIMITS.excerpt} characters; truncated`);
    }
    if (input.title.length > ARTICLE_LIMITS.title) {
      throw new BadRequestException(`publish-draft: title is longer than ${ARTICLE_LIMITS.title} characters`);
    }

    let slug: string | undefined;
    if (input.slug !== undefined && input.slug.trim() !== '') {
      slug = normalizeSlug(input.slug);
      if (!slug) throw new BadRequestException(`publish-draft: slug "${input.slug}" has no usable characters (a-z, 0-9, -)`);
      if (slug !== input.slug.trim()) warnings.push(`slug normalized to Calliope's rules: "${input.slug}" -> "${slug}"`);
    }

    let cover: ReturnType<typeof buildCoverImage>;
    try {
      cover = buildCoverImage(input.coverImage);
    } catch (e) {
      if (e instanceof ArticlePayloadError) throw new BadRequestException(`publish-draft: ${e.message}`);
      throw e;
    }
    if (input.publish === true && !cover.complete) {
      throw new BadRequestException(
        'publish-draft: publishing needs a cover image with url, alt text, width and height (Calliope refuses to publish ' +
          'without one). Add them, or ship as a draft and let an editor finish the image.',
      );
    }
    if (input.coverImage?.url && !cover.complete) {
      warnings.push('cover image sent as a URL only (no alt/width/height): fine for a draft, but it must be completed before publishing');
    }

    const { tagIds, tagsToCreate } = await this.resolveTags(blogId, input, opts.createTags, warnings);
    const metaDescription = input.metadata.metaDescription.trim().slice(0, ARTICLE_LIMITS.socialDescription);

    const payload: ArticlePayload = {
      id: randomUUID(),
      title: input.title,
      ...(slug ? { slug } : {}),
      excerpt,
      content,
      ...(cover.coverImage ? { coverImage: cover.coverImage } : {}),
      ...(cover.coverImageUrl ? { coverImageUrl: cover.coverImageUrl } : {}),
      readingTimeMinutes: estimateReadingMinutes(plain),
      ...(metaDescription ? { seo: { socialDescription: metaDescription } } : {}),
      authorId: author.uuid,
      ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      ...(tagIds.length > 0 ? { tagIds } : {}),
      status: input.publish === true ? 'PUBLISHED' : 'DRAFT',
    };
    return { blogId, payload, warnings, tagsToCreate };
  }

  /** Picked ids win; otherwise each name maps to an existing tag (by name or slug), and missing ones are created on ship. */
  private async resolveTags(
    blogId: string,
    input: PublishDraftInput,
    createMissing: boolean,
    warnings: string[],
  ): Promise<{ tagIds: string[]; tagsToCreate: string[] }> {
    if (input.tagIds && input.tagIds.length > 0) {
      return { tagIds: [...new Set(input.tagIds)].slice(0, ARTICLE_LIMITS.tagIds), tagsToCreate: [] };
    }
    const names = [...new Set(input.metadata.tags.map((t) => t.trim()).filter(Boolean))].slice(0, ARTICLE_LIMITS.tagIds);
    if (names.length === 0) return { tagIds: [], tagsToCreate: [] };

    const existing = await this.publisher.listTags(blogId);
    const byKey = new Map<string, string>();
    for (const t of existing) {
      byKey.set(t.name.toLowerCase(), t.id);
      byKey.set(t.slug.toLowerCase(), t.id);
    }
    const tagIds: string[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const id = byKey.get(name.toLowerCase()) ?? byKey.get(normalizeSlug(name));
      if (id) tagIds.push(id);
      else missing.push(name);
    }
    if (missing.length > 0 && createMissing) {
      for (const name of missing) tagIds.push((await this.publisher.createTag(blogId, name)).id);
      warnings.push(`created ${missing.length} new tag(s) on the blog: ${missing.join(', ')}`);
    } else if (missing.length > 0) {
      warnings.push(`${missing.length} tag(s) do not exist yet and will be created on ship: ${missing.join(', ')}`);
    }
    return { tagIds: [...new Set(tagIds)], tagsToCreate: createMissing ? [] : missing };
  }

  private async resolveBlogId(input: PublishDraftInput): Promise<string> {
    const explicit = input.blogUuid?.trim();
    if (explicit) return explicit;
    if (input.clientKey) {
      const registry = this.registry();
      const client = registry ? await registry.find(input.clientKey) : null;
      if (!client) throw new UnknownClientKeyError(input.clientKey, registry ? 'no stored client by that key' : 'client registry unavailable');
      return client.blogUuid;
    }
    const fallback = this.config.calliope.defaultBlogId;
    if (!fallback) throw new ContentServiceNotConfiguredError(['a blog (pass blogUuid or clientKey, or set CALLIOPE_BLOG_ID)']);
    return fallback;
  }

  /** Best-effort: a failed record only means a later persona might include this article — warn, never fail the ship. */
  private async recordGenerated(articleId: string, blogId: string, warnings: string[]): Promise<void> {
    if (!this.recorder) return;
    try {
      const tenantId = (await this.registry()?.findByBlogUuid(blogId))?.tenantId;
      if (tenantId) await this.recorder.record(articleId, tenantId);
    } catch (error) {
      warnings.push(`could not record the article as EQ-written (${(error as Error).message}); a later persona may include it`);
    }
  }

  private registryCache: ClientRegistry | null | undefined;
  private registry(): ClientRegistry | null {
    if (this.registryCache === undefined) {
      try {
        this.registryCache = this.moduleRef?.get(ClientRegistry, { strict: false }) ?? null;
      } catch {
        this.registryCache = null;
      }
    }
    return this.registryCache;
  }
}

/** Field-by-field read-back comparison against what was sent. */
function compare(sent: ArticlePayload, readBack: StoredArticle | null): string[] {
  if (!readBack) return ['Read-back returned no article for the id Calliope just gave us on create.'];
  const out: string[] = [];
  if (readBack.title !== sent.title) out.push(`title mismatch: sent "${sent.title}", read back "${readBack.title}"`);
  if (sent.excerpt !== undefined && readBack.excerpt !== sent.excerpt) {
    out.push(`excerpt mismatch: sent "${sent.excerpt ?? ''}", read back "${readBack.excerpt ?? ''}"`);
  }
  if (sent.slug && readBack.slug !== sent.slug) out.push(`slug mismatch: sent "${sent.slug}", read back "${readBack.slug}"`);
  if (JSON.stringify(readBack.content) !== JSON.stringify(sent.content)) {
    out.push('content mismatch: the read-back content blocks do not match what was sent');
  }
  if (sent.categoryId !== undefined && (readBack.categoryId ?? null) !== (sent.categoryId ?? null)) {
    out.push(`category mismatch: sent ${sent.categoryId ?? 'none'}, read back ${readBack.categoryId ?? 'none'}`);
  }
  const sentTags = new Set(sent.tagIds ?? []);
  const readTags = new Set(readBack.tagIds);
  if (sentTags.size !== readTags.size || [...sentTags].some((t) => !readTags.has(t))) {
    out.push(`tag mismatch: sent [${[...sentTags].join(', ')}], read back [${[...readTags].join(', ')}]`);
  }
  if (readBack.status !== sent.status) {
    out.push(`status mismatch: requested ${sent.status}, Calliope reports ${readBack.status} — verify the article's public state`);
  }
  return out;
}
