import type { ArticlePayload } from '../article-payload';

export const CONTENT_PUBLISH_PORT = Symbol('CONTENT_PUBLISH_PORT');

/** A category or tag on the blog (read-only pick-list entry for the ship dialog). */
export interface BlogTaxonomy {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** A recent article on the blog — a lightweight row, no body. */
export interface BlogArticleSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly excerpt: string | null;
  readonly status: string;
  readonly publishedAt: string | null;
  readonly categoryId: string | null;
  readonly tags: readonly string[];
}

/** An article as the content service stores it — what the read-back verification compares against. */
export interface StoredArticle {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly excerpt: string | null;
  readonly content: unknown;
  readonly status: string;
  readonly categoryId: string | null;
  readonly tagIds: readonly string[];
}

/**
 * Writes finished drafts into the client's blog on the content service
 * (Calliope) and reads them back. Every method runs against the blog it is
 * given, authenticated as the current client's Cerberus app.
 */
export interface ContentPublishPort {
  createArticle(blogId: string, payload: ArticlePayload): Promise<StoredArticle>;
  /** null when the article does not exist. */
  getArticle(blogId: string, articleId: string): Promise<StoredArticle | null>;
  listCategories(blogId: string): Promise<BlogTaxonomy[]>;
  listTags(blogId: string): Promise<BlogTaxonomy[]>;
  createTag(blogId: string, name: string): Promise<BlogTaxonomy>;
  /** Most recent articles first; `limit` is capped by the adapter. */
  listArticles(blogId: string, filter: { categoryId?: string; limit?: number }): Promise<BlogArticleSummary[]>;
}
