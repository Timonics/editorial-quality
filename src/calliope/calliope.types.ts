/**
 * The slices of Calliope's v1 management API EQ reads and writes
 * (calliope docs/API.md + docs/openapi.yaml). Management responses carry
 * more fields than these; only what EQ uses is typed.
 */

export type CalliopeArticleStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface CalliopeTaxonomy {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface CalliopeAuthor {
  readonly id: string;
  readonly name: string;
}

export interface CalliopeCoverImage {
  readonly url: string;
  readonly alt: string;
  readonly caption?: string | null;
  readonly credit?: string | null;
  readonly width: number;
  readonly height: number;
}

/** A management list row (no `content`). */
export interface CalliopeArticleSummary {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly excerpt: string | null;
  readonly status: CalliopeArticleStatus;
  readonly publishedAt: string | null;
  readonly authorId: string;
  readonly categoryId: string | null;
  readonly tags: readonly CalliopeTaxonomy[];
}

/** A management detail read — includes the block `content`. */
export interface CalliopeArticle extends CalliopeArticleSummary {
  readonly content: unknown;
  readonly coverImage: CalliopeCoverImage | null;
  readonly coverImageUrl: string | null;
  readonly seo: Record<string, unknown>;
}

/** POST /v1/blogs/:blogId/articles body (CreateArticleDto) — what EQ sends. */
export interface CalliopeCreateArticleBody {
  /** Client-supplied UUID: Calliope's idempotency primitive — a replayed create returns the existing article. */
  readonly id: string;
  readonly title: string;
  readonly slug?: string;
  readonly excerpt?: string | null;
  readonly content: unknown;
  readonly coverImage?: CalliopeCoverImage | null;
  readonly coverImageUrl?: string | null;
  readonly readingTimeMinutes?: number | null;
  readonly seo?: { readonly socialDescription?: string | null; readonly noIndex?: boolean };
  readonly authorId: string;
  readonly categoryId?: string | null;
  readonly tagIds?: readonly string[];
  readonly status?: 'DRAFT' | 'PUBLISHED';
}

export interface CalliopeListEnvelope<T> {
  readonly data: T[];
  readonly meta: { readonly total: number; readonly page: number; readonly pageSize: number };
}

export interface CalliopeArticleFilter {
  readonly status?: CalliopeArticleStatus;
  readonly authorId?: string;
  readonly categoryId?: string;
  readonly page?: number;
  /** Calliope caps pageSize at 100. */
  readonly pageSize?: number;
}
