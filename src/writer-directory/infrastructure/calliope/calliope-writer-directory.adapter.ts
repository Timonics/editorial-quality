import { Injectable } from '@nestjs/common';
import { CalliopeClient } from '../../../calliope/calliope.client';
import type { CalliopeArticleSummary } from '../../../calliope/calliope.types';
import { blocksToHtml } from '../../../content/domain/content-blocks';
import { mapWithConcurrency } from '../../../common/concurrency';
import { AmbiguousWriterError } from '../../domain/errors/writer-directory.error';
import type {
  WriterDirectoryArticle,
  WriterDirectoryAuthor,
  WriterDirectoryPort,
  WriterDirectorySampleArticle,
} from '../../domain/ports/writer-directory.port';

/** Calliope management lists cap pageSize at 100. */
const MAX_PAGE = 100;
/** Detail reads (lists carry no content) run a few at a time, not all at once. */
const DETAIL_CONCURRENCY = 5;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Calliope's own slugify (calliope src/blogging/domain/slug.ts), so EQ handles match Calliope's URL rules. */
export function slugifyName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Writer/article reads from the current client's Calliope blog.
 *
 * Calliope stores content as JSON blocks; every body is rendered to HTML
 * here (blocksToHtml) because persona and calibration measure HTML
 * (paragraphs, `<a href>` outbound links). Management list rows carry no
 * `content`, so bodies come from one detail read per article — bounded by
 * the caller's limit and run with limited concurrency.
 */
@Injectable()
export class CalliopeWriterDirectoryAdapter implements WriterDirectoryPort {
  constructor(private readonly calliope: CalliopeClient) {}

  async findAuthorBySlug(slug: string): Promise<WriterDirectoryAuthor | null> {
    const handle = slug.trim();
    const authors = await this.calliope.listAuthors();
    let match = UUID_RE.test(handle) ? authors.find((a) => a.id.toLowerCase() === handle.toLowerCase()) : undefined;
    if (!match) {
      const wanted = slugifyName(handle);
      const matches = authors.filter((a) => slugifyName(a.name) === wanted);
      if (matches.length > 1) throw new AmbiguousWriterError(slug, matches.map((a) => a.id));
      match = matches[0];
    }
    if (!match) return null;
    const published = await this.calliope.listArticles({ status: 'PUBLISHED', authorId: match.id, pageSize: 1 });
    return { uuid: match.id, name: match.name, slug: slugifyName(match.name), postsCount: published.meta.total };
  }

  async listRecentArticlesWithContent(authorUuid: string, limit: number): Promise<WriterDirectoryArticle[]> {
    const rows = await this.recentPublished(limit, authorUuid);
    return mapWithConcurrency(rows, DETAIL_CONCURRENCY, async (row) => ({
      uuid: row.id,
      title: row.title,
      content: await this.htmlOf(row.id),
      publishedAt: row.publishedAt,
    }));
  }

  async listRecentArticlesSiteWide(limit: number): Promise<WriterDirectorySampleArticle[]> {
    const rows = await this.recentPublished(limit);
    return mapWithConcurrency(rows, DETAIL_CONCURRENCY, async (row) => ({
      uuid: row.id,
      title: row.title,
      excerpt: row.excerpt,
      content: await this.htmlOf(row.id),
      tags: row.tags.map((t) => t.name),
      publishedAt: row.publishedAt,
    }));
  }

  /** The newest `limit` PUBLISHED articles (optionally one author's), across as many pages as needed. */
  private async recentPublished(limit: number, authorId?: string): Promise<CalliopeArticleSummary[]> {
    const out: CalliopeArticleSummary[] = [];
    for (let page = 1; out.length < limit; page++) {
      const envelope = await this.calliope.listArticles({
        status: 'PUBLISHED',
        authorId,
        page,
        pageSize: Math.min(MAX_PAGE, limit),
      });
      out.push(...envelope.data);
      if (envelope.data.length === 0 || page * envelope.meta.pageSize >= envelope.meta.total) break;
    }
    return out.slice(0, limit);
  }

  private async htmlOf(articleId: string): Promise<string | null> {
    const article = await this.calliope.getArticle(articleId);
    if (!article) return null;
    const html = blocksToHtml(article.content);
    return html.trim() === '' ? null : html;
  }
}
