import { Injectable } from '@nestjs/common';
import { CalliopeClient } from '../../../calliope/calliope.client';
import type { CalliopeArticle } from '../../../calliope/calliope.types';
import type { ArticlePayload } from '../../domain/article-payload';
import type {
  BlogArticleSummary,
  BlogTaxonomy,
  ContentPublishPort,
  StoredArticle,
} from '../../domain/ports/content-publish.port';

/** Hard cap on the ship dialog's article pick-list (one Calliope page). */
const MAX_LIST = 100;

const toStored = (a: CalliopeArticle): StoredArticle => ({
  id: a.id,
  title: a.title,
  slug: a.slug,
  excerpt: a.excerpt,
  content: a.content,
  status: a.status,
  categoryId: a.categoryId,
  tagIds: (a.tags ?? []).map((t) => t.id),
});

const toTaxonomy = (t: { id: string; name: string; slug: string }): BlogTaxonomy => ({ id: t.id, name: t.name, slug: t.slug });

@Injectable()
export class CalliopePublishAdapter implements ContentPublishPort {
  constructor(private readonly calliope: CalliopeClient) {}

  async createArticle(blogId: string, payload: ArticlePayload): Promise<StoredArticle> {
    return toStored(await this.calliope.createArticle(payload, blogId));
  }

  async getArticle(blogId: string, articleId: string): Promise<StoredArticle | null> {
    const article = await this.calliope.getArticle(articleId, blogId);
    return article ? toStored(article) : null;
  }

  async listCategories(blogId: string): Promise<BlogTaxonomy[]> {
    return (await this.calliope.listCategories(blogId)).map(toTaxonomy);
  }

  async listTags(blogId: string): Promise<BlogTaxonomy[]> {
    return (await this.calliope.listTags(blogId)).map(toTaxonomy);
  }

  async createTag(blogId: string, name: string): Promise<BlogTaxonomy> {
    return toTaxonomy(await this.calliope.createTag(name, blogId));
  }

  async listArticles(blogId: string, filter: { categoryId?: string; limit?: number }): Promise<BlogArticleSummary[]> {
    const pageSize = Math.min(Math.max(filter.limit ?? MAX_LIST, 1), MAX_LIST);
    const page = await this.calliope.listArticles({ categoryId: filter.categoryId, pageSize }, blogId);
    return page.data.map((a) => ({
      id: a.id,
      title: a.title,
      slug: a.slug,
      excerpt: a.excerpt,
      status: a.status,
      publishedAt: a.publishedAt,
      categoryId: a.categoryId,
      tags: (a.tags ?? []).map((t) => t.name),
    }));
  }
}
