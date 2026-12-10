import { assertContentContract, type ContentBlock } from '../../content/domain/content-blocks';

/**
 * The exact body EQ sends to Calliope's `POST /v1/blogs/:blogId/articles`
 * (CreateArticleDto). Kept as a plain JSON-able object so the ship dialog
 * can preview it verbatim and an operator can hand-edit it (the raw payload
 * override) before shipping.
 */
export interface ArticlePayload {
  /** Client-minted UUID: Calliope's idempotency key — a retried ship returns the same article, never a duplicate. */
  readonly id: string;
  readonly title: string;
  readonly slug?: string;
  readonly excerpt?: string | null;
  readonly content: readonly ContentBlock[];
  readonly coverImage?: CoverImage | null;
  readonly coverImageUrl?: string | null;
  readonly readingTimeMinutes?: number | null;
  readonly seo?: { readonly socialDescription?: string | null };
  readonly authorId: string;
  readonly categoryId?: string | null;
  readonly tagIds?: readonly string[];
  readonly status: 'DRAFT' | 'PUBLISHED';
}

/** Calliope's structured hero image. Publishing requires url, alt, width and height. */
export interface CoverImage {
  readonly url: string;
  readonly alt: string;
  readonly caption?: string | null;
  readonly credit?: string | null;
  readonly width: number;
  readonly height: number;
}

/** What an operator gives for the cover image: a plain image URL plus whatever details they have. */
export interface CoverImageInput {
  readonly url: string;
  readonly alt?: string;
  readonly caption?: string;
  readonly credit?: string;
  readonly width?: number;
  readonly height?: number;
}

const WORDS_PER_MINUTE = 230;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Calliope's DTO bounds (CreateArticleDto). */
const LIMITS = { title: 300, slug: 200, excerpt: 1000, alt: 500, caption: 1000, credit: 500, socialDescription: 500, tagIds: 50 } as const;

export class ArticlePayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArticlePayloadError';
  }
}

function httpUrl(raw: string, what: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ArticlePayloadError(`${what} must be an absolute http(s) URL, got "${raw}"`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ArticlePayloadError(`${what} must be an http(s) URL, got "${raw}"`);
  }
  return url.toString();
}

const positiveInt = (value: number | undefined): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

/**
 * Turns the operator's cover image into Calliope's shape: the full
 * `coverImage` object when url, alt, width and height are all known (what
 * publishing requires), otherwise just `coverImageUrl` — enough for a DRAFT,
 * which an editor completes in their CMS before publishing.
 */
export function buildCoverImage(input: CoverImageInput | undefined): {
  coverImage?: CoverImage;
  coverImageUrl?: string;
  complete: boolean;
} {
  if (!input?.url?.trim()) return { complete: false };
  const url = httpUrl(input.url, 'cover image url');
  const alt = input.alt?.trim() ?? '';
  if (alt.length > LIMITS.alt) throw new ArticlePayloadError(`cover image alt text is longer than ${LIMITS.alt} characters`);
  if ((input.width !== undefined && !positiveInt(input.width)) || (input.height !== undefined && !positiveInt(input.height))) {
    throw new ArticlePayloadError('cover image width and height must be positive whole numbers (pixels)');
  }
  if (alt && positiveInt(input.width) && positiveInt(input.height)) {
    return {
      coverImage: {
        url,
        alt,
        caption: input.caption?.trim().slice(0, LIMITS.caption) || null,
        credit: input.credit?.trim().slice(0, LIMITS.credit) || null,
        width: input.width,
        height: input.height,
      },
      complete: true,
    };
  }
  return { coverImageUrl: url, complete: false };
}

export function estimateReadingMinutes(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/** Calliope's slug rules (calliope src/blogging/domain/slug.ts): lowercase, hyphenated, a-z0-9 only. */
export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Validates an operator-edited raw payload (the ship dialog's "Raw payload"
 * view, `eq-ce ship --payload-override`) and returns it in the ArticlePayload
 * shape. Only the CreateArticleDto fields are kept — anything else would be
 * silently dropped by Calliope, so it is dropped here, visibly, instead.
 * Calliope re-validates everything on create; this check exists so a bad
 * edit fails with a clear message before any network call.
 */
export function parseArticlePayloadOverride(raw: unknown, mintedId: string): ArticlePayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ArticlePayloadError('the payload override must be a JSON object (the Calliope create-article body)');
  }
  const o = raw as Record<string, unknown>;
  const str = (key: string, max: number, required = false): string | undefined => {
    const value = o[key];
    if (value === undefined || value === null) {
      if (required) throw new ArticlePayloadError(`the payload override needs "${key}"`);
      return undefined;
    }
    if (typeof value !== 'string' || (required && value.trim() === '')) {
      throw new ArticlePayloadError(`the payload override's "${key}" must be a${required ? ' non-empty' : ''} string`);
    }
    if (value.length > max) throw new ArticlePayloadError(`the payload override's "${key}" is longer than ${max} characters`);
    return value;
  };

  const title = str('title', LIMITS.title, true)!;
  const authorId = str('authorId', 64, true)!;
  if (!UUID_RE.test(authorId)) throw new ArticlePayloadError('the payload override\'s "authorId" must be a Calliope author UUID');
  const id = o.id === undefined ? mintedId : str('id', 64)!;
  if (!UUID_RE.test(id)) throw new ArticlePayloadError('the payload override\'s "id" must be a UUID (or omit it)');

  if (!Array.isArray(o.content)) throw new ArticlePayloadError('the payload override\'s "content" must be an array of blocks');
  const content = o.content as ContentBlock[];
  try {
    assertContentContract(content);
  } catch (e) {
    throw new ArticlePayloadError(`the payload override's content is invalid: ${(e as Error).message}`);
  }

  const status = o.status ?? 'DRAFT';
  if (status !== 'DRAFT' && status !== 'PUBLISHED') {
    throw new ArticlePayloadError('the payload override\'s "status" must be "DRAFT" or "PUBLISHED" (EQ never archives)');
  }
  if (o.tagIds !== undefined && (!Array.isArray(o.tagIds) || o.tagIds.some((t) => typeof t !== 'string' || !UUID_RE.test(t)))) {
    throw new ArticlePayloadError('the payload override\'s "tagIds" must be an array of tag UUIDs');
  }
  if (Array.isArray(o.tagIds) && o.tagIds.length > LIMITS.tagIds) {
    throw new ArticlePayloadError(`the payload override has more than ${LIMITS.tagIds} tagIds`);
  }
  const categoryId = o.categoryId === null ? null : str('categoryId', 64);
  if (categoryId && !UUID_RE.test(categoryId)) throw new ArticlePayloadError('the payload override\'s "categoryId" must be a UUID');
  if (o.coverImage !== undefined && o.coverImage !== null && (typeof o.coverImage !== 'object' || Array.isArray(o.coverImage))) {
    throw new ArticlePayloadError('the payload override\'s "coverImage" must be an object or null');
  }
  const coverImageUrl = str('coverImageUrl', 2048);
  const slug = str('slug', LIMITS.slug);
  const seo = o.seo !== undefined && typeof o.seo === 'object' && o.seo !== null ? (o.seo as ArticlePayload['seo']) : undefined;

  return {
    id,
    title,
    ...(slug !== undefined ? { slug } : {}),
    ...(o.excerpt !== undefined ? { excerpt: o.excerpt === null ? null : str('excerpt', LIMITS.excerpt)! } : {}),
    content,
    ...(o.coverImage !== undefined ? { coverImage: o.coverImage as CoverImage | null } : {}),
    ...(coverImageUrl !== undefined ? { coverImageUrl: httpUrl(coverImageUrl, 'coverImageUrl') } : {}),
    ...(typeof o.readingTimeMinutes === 'number' ? { readingTimeMinutes: o.readingTimeMinutes } : {}),
    ...(seo ? { seo } : {}),
    authorId,
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(Array.isArray(o.tagIds) ? { tagIds: o.tagIds as string[] } : {}),
    status,
  };
}

export { LIMITS as ARTICLE_LIMITS };
