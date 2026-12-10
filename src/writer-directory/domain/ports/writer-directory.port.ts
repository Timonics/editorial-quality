export const WRITER_DIRECTORY_PORT = Symbol('WRITER_DIRECTORY_PORT');

export interface WriterDirectoryAuthor {
  /** The content service's author id (a Calliope author UUID). */
  readonly uuid: string;
  readonly name: string | null;
  /** The writer's URL-safe handle: slugified name (Calliope authors have no slug of their own). */
  readonly slug: string | null;
  /** How many PUBLISHED articles the author has — callers check it against MIN_POSTS_FOR_PERSONA. */
  readonly postsCount: number;
}

export interface WriterDirectoryArticle {
  readonly uuid: string;
  readonly title: string | null;
  /** The article body as HTML — the form persona measurement reads. */
  readonly content: string | null;
  readonly publishedAt: string | null;
}

/** Full enough to be scored by ScoringPort (title/excerpt/content/tags) — used for P3's site-wide threshold calibration sample, not tied to any one author. */
export interface WriterDirectorySampleArticle {
  readonly uuid: string;
  readonly title: string | null;
  readonly excerpt: string | null;
  /** HTML, as above. */
  readonly content: string | null;
  readonly tags: string[];
  readonly publishedAt: string | null;
}

/**
 * Read-only author/article lookups on the current client's blog, shared by
 * the persona (voice) and calibration (site threshold) features and by
 * publishing's author resolution. Only PUBLISHED articles count: a writer's
 * voice and a site's bar come from what actually ran.
 */
export interface WriterDirectoryPort {
  /** The author matching this handle (author id or slugified name), or null when none does. */
  findAuthorBySlug(slug: string): Promise<WriterDirectoryAuthor | null>;
  /**
   * A single bounded page of an author's most recent published articles,
   * newest first, WITH body content. Deliberately not the whole corpus — a
   * persona signal doesn't need it.
   */
  listRecentArticlesWithContent(authorUuid: string, limit: number): Promise<WriterDirectoryArticle[]>;
  /**
   * A bounded sample of the site's own recent published articles, any author —
   * used to calibrate the site's EQ threshold against how its real content scores.
   */
  listRecentArticlesSiteWide(limit: number): Promise<WriterDirectorySampleArticle[]>;
}
