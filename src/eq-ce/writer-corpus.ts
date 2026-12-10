/**
 * Writer corpus loader for EQ-CE-10 personas, read from the blog on
 * Calliope (CALLIOPE_BLOG_ID, as the deployment's default Cerberus app).
 *
 * Strategy, deliberately bounded rather than exhaustive:
 *   1. Every author on the blog (CalliopeClient.listAuthors).
 *   2. Skip writers with too few PUBLISHED articles to give a meaningful
 *      style signal (MIN_POSTS_FOR_PERSONA).
 *   3. For each eligible writer, a single bounded page of their most
 *      recent published articles WITH content (ARTICLES_PER_WRITER_SAMPLE)
 *      — NOT their entire corpus.
 *   4. Content blocks are rendered to HTML (the same adapter the API uses)
 *      and stripped to plain prose (stripHtml) before style-vector.ts's
 *      tokenizer, which expects plain text.
 *
 * The `site` parameter labels the run; the blog comes from CALLIOPE_BLOG_ID.
 */

import { CalliopeWriterDirectoryAdapter, slugifyName } from '../writer-directory/infrastructure/calliope/calliope-writer-directory.adapter';
import { calliopeFromEnv } from './calliope-cli';
import type { Article } from './style-vector';

export const MIN_POSTS_FOR_PERSONA = 5;
const ARTICLES_PER_WRITER_SAMPLE = 20;
/**
 * Minimum average word count across a writer's sample to count as a real
 * editorial voice. QA/test accounts ("Test Article 1", 1-4 words per post)
 * can clear MIN_POSTS_FOR_PERSONA, and a style vector computed from them is
 * noise that also distorts the population's normalization stats. 50 is far
 * above test content and far below any real article — a wide margin, not a
 * tuned boundary.
 */
export const MIN_AVG_WORDS_PER_ARTICLE = 50;

/**
 * House and placeholder bylines — not one person's voice. A style vector
 * averaged over a generic byline's output represents no writer, and as one
 * extreme point it skews normalizeVectors' mean/stddev for everyone else.
 * Deliberately a short list of unambiguous generic handles, optionally with
 * an auto-increment suffix (CMSs mint "admin-2", "staff-3", ...), not a
 * "does this look like a person's name" classifier: real people can have
 * one-word or brand-like names.
 */
const GENERIC_BYLINE_PATTERNS: RegExp[] = [
  /^(admin|administrator|editor|editors|editorial|editorial-team|staff|staff-writer|newsroom|team|guest|guest-author|contributor|anonymous|unknown|sample-author)(-\d+)?$/,
];

/**
 * Blog-specific exclusions, per deployment: EQ_EXCLUDED_BYLINES is a
 * comma-separated list of author slugs (slugified names, as Calliope would
 * produce them) to treat as non-individual — e.g. a brand's own byline or a
 * legacy legal/utility account. Read from the environment on each call so
 * the CLI and the API agree without plumbing config through.
 */
function excludedBylines(): Set<string> {
  return new Set(
    (process.env.EQ_EXCLUDED_BYLINES ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Exported so the persona-lookup GraphQL flow (`GetWriterPersonaUseCase`)
 * can reject the same known non-individual/non-editorial bylines this
 * file's population-wide gate already excludes, rather than duplicating
 * the exclusion list and risking the two drifting apart.
 */
export function isNonIndividualByline(slug: string | null): boolean {
  if (!slug) return false;
  const normalized = slug.trim().toLowerCase();
  if (excludedBylines().has(normalized)) return true;
  return GENERIC_BYLINE_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Strip an HTML article body to plain prose. Preserves paragraph breaks
 * (style-vector.ts splits on blank lines) and decodes the common entities.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<\/(p|div|blockquote|li|h[1-6])>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Load real per-writer article corpora from the Calliope blog for the
 * persona sanity check.
 */
export async function loadWriterVectors(
  site: string,
): Promise<{ writers: string[]; articlesByWriter: Map<string, Article[]> }> {
  const calliope = calliopeFromEnv();
  const directory = new CalliopeWriterDirectoryAdapter(calliope);

  const authors = await calliope.listAuthors();
  const eligible: { id: string; name: string }[] = [];
  for (const author of authors) {
    if (isNonIndividualByline(slugifyName(author.name))) continue;
    const published = await calliope.listArticles({ status: 'PUBLISHED', authorId: author.id, pageSize: 1 });
    if (published.meta.total >= MIN_POSTS_FOR_PERSONA) eligible.push(author);
  }

  const articlesByWriter = new Map<string, Article[]>();
  for (const author of eligible) {
    if (!author.name) continue;
    const raw = await directory.listRecentArticlesWithContent(author.id, ARTICLES_PER_WRITER_SAMPLE);
    const articles: Article[] = raw
      .filter((a) => a.content && a.content.trim().length > 0)
      .map((a) => ({
        author: author.name,
        title: a.title ?? undefined,
        body: stripHtml(a.content as string),
        publishedAt: a.publishedAt ?? undefined,
      }));
    if (articles.length === 0) continue;

    const avgWords =
      articles.reduce((sum, a) => sum + a.body.split(/\s+/).filter(Boolean).length, 0) / articles.length;
    if (avgWords < MIN_AVG_WORDS_PER_ARTICLE) continue; // test/QA/placeholder byline, not a real voice

    articlesByWriter.set(author.name, articles);
  }

  const writers = Array.from(articlesByWriter.keys()).sort();
  // This is the absolute floor (need >=2 writers to form even one
  // pair at all) — NOT the floor for a statistically trustworthy
  // verdict, which is distance.ts's MIN_WRITERS_FOR_STATISTICAL_CHECK
  // (currently 5). Populations of 2-4 pass this check fine and flow
  // through to evaluatePersonas(), which reports its own
  // 'insufficient_data' status with the real threshold stated —
  // this error is only for the "can't even attempt it" case.
  if (writers.length < 2) {
    throw new Error(
      `Persona sanity requires at least 2 writers with >= ${MIN_POSTS_FOR_PERSONA} posts and >= ${MIN_AVG_WORDS_PER_ARTICLE} avg words/article on site '${site}' ` +
        `to even attempt a comparison; found ${writers.length} eligible (of ${authors.length} total authors). ` +
        '(Note: 2 is the absolute minimum to form a pair, not the minimum for a statistically trustworthy verdict — ' +
        'see distance.ts\'s MIN_WRITERS_FOR_STATISTICAL_CHECK for that.)',
    );
  }
  return { writers, articlesByWriter };
}
