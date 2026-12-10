/**
 * Crawler corpus loader — reads the JSON files written by
 * `scripts/crawl-author-corpus.mjs` so the draft pipeline can use
 * an external-blog author's voice without them having any Calliope posts.
 *
 * The persona use case (`get-writer-persona.use-case.ts`) calls into
 * here FIRST. The decision rule is **file existence, not intelligence**:
 *
 *   - File present at `~/.eq-ce/corpus/<target>/<writerSlug>.json` → use it
 *   - File absent                                                → fall back to Calliope
 *
 * This makes the operator's "undo" path trivial: `rm` the file and
 * drafts for that writer automatically use Calliope again. No migration,
 * no flag to flip, no build artifact. The tradeoff is that two corpora
 * for the same writer are NEVER mixed — if the crawler file exists,
 * Calliope is not consulted at all (not even to fill gaps). That's
 * deliberate. Mixed sources corrupt the StyleVector (different topic
 * distributions + sample-size weighting), and a single-writer corpus
 * has to come from one place.
 *
 * File shape (matches what crawl-author-corpus.mjs writes at L305-321):
 *   {
 *     writerSlug, authorUuid, authorName,
 *     source: { site, authorUrl, authorSlug, crawledAt },
 *     target: { siteUuid, blogUuid },
 *     articles: [{ title, url, publishedAt, authorName, text,
 *       externalLinks? }, ...],
 *     profile: { avgWordsPerArticle, avgExternalLinksPerArticle, ... }
 *       (informational only — the loader re-derives stats from the
 *       articles array on read, so stale profile values can't drift from
 *       the actual article body)
 *   }
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { MIN_AVG_WORDS_PER_ARTICLE } from './writer-corpus';
import type { Article } from './style-vector';

export const CRAWLER_CORPUS_HOME = join(homedir(), '.eq-ce', 'corpus');

/** Where a writer's persona voice came from. `'mixed'` is impossible by construction. */
export type CorpusSource = 'crawler' | 'calliope';

/** Result of a successful crawler-corpus read — never empty, always attributed. */
export interface CrawlerCorpus {
  readonly writerSlug: string;
  readonly authorName: string | null;
  readonly articles: Article[];
  /** Where this came from on disk. Surfaced to the dashboard so the operator can see which source fired. */
  readonly source: {
    readonly site: string;
    readonly authorUrl: string;
    readonly authorSlug: string;
    readonly crawledAt: string;
  };
  /** Target-site identity (or source site fallback if neither was given at crawl time). */
  readonly target: { readonly siteUuid: string | null; readonly blogUuid: string | null };
  /**
   * Average outbound external links per article across the corpus,
   * re-derived from the per-article counts on read (so stale profile
   * values can't drift, same philosophy as the word floor). `null` when
   * NO article carried a link count — corpus files written before the
   * external-links signal existed. Callers must treat null as "unknown",
   * not zero.
   */
  readonly avgExternalLinksPerArticle: number | null;
}

interface CrawlerDocumentShape {
  writerSlug?: string;
  authorUuid?: string | null;
  authorName?: string | null;
  source?: { site?: string; authorUrl?: string; authorSlug?: string; crawledAt?: string };
  target?: { siteUuid?: string | null; blogUuid?: string | null };
  articles?: Array<{
    title?: string | null;
    url?: string;
    publishedAt?: string | null;
    authorName?: string | null;
    text?: string;
    externalLinks?: number;
  }>;
}

/**
 * Validate the JSON shape we just read. Throws if the file was hand-edited
 * into something we can't consume. Loud failures beat silent garbage in
 * the StyleVector downstream.
 */
function parseCrawlerDocument(raw: unknown): CrawlerDocumentShape {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('crawler corpus file: top-level must be an object');
  }
  const doc = raw as CrawlerDocumentShape;
  if (!Array.isArray(doc.articles)) {
    throw new Error('crawler corpus file: missing `articles` array');
  }
  return doc;
}

/**
 * Map the crawler's on-disk article shape to the in-memory `Article` shape
 * the StyleVector + downstream consumers expect. `text` → `body`, `author`
 * is the writer slug (set by `buildProfile` in the crawler script).
 */
function mapCrawlerArticle(slug: string, a: NonNullable<CrawlerDocumentShape['articles']>[number]): Article | null {
  const body = typeof a.text === 'string' ? a.text : '';
  if (body.trim().length === 0) return null;
  return {
    author: slug,
    title: a.title ?? undefined,
    body,
    publishedAt: a.publishedAt ?? undefined,
    externalLinks: typeof a.externalLinks === 'number' ? a.externalLinks : undefined,
  };
}

/**
 * Try to read a writer's crawler corpus from disk. Returns `null` if the
 * file doesn't exist (the common case — the operator hasn't crawled this
 * writer yet). Throws only for malformed JSON or shape mismatches — those
 * should be loud so the operator knows the file needs re-crawling, not
 * silently fall back to Calliope (which would silently mix corpora — the
 * exact failure mode this whole loader exists to prevent).
 *
 * `writerSlug` may be EITHER the writer's slug or their target-site
 * author uuid — the crawl script keys the file by target uuid when no
 * --writer-slug was given (STORAGE_KEY = writerSlug ?? authorUuid ?? source
 * slug), so both are legitimate lookup keys. Exact filename matches are
 * tried first; when those miss, an identity scan reads each candidate
 * file's `writerSlug`/`authorUuid` fields (see findByIdentityScan).
 *
 * `target` resolves the corpus file's location. Order:
 *   1. The explicit `target` arg (the blog uuid from the caller)
 *   2. Every bucket directory under the corpus home, oldest-name-first
 *      (sorted) — this is how crawls run with `--blog-uuid` are found even
 *      when the caller doesn't know which blog the corpus belongs to
 *   3. The corpus home dir directly (operator stored the file at root)
 *
 * `home` is injectable so tests can point at a fixture directory instead of
 * the real `~/.eq-ce/corpus`.
 */
export async function loadCrawlerCorpus(
  writerSlug: string,
  target: { blogUuid?: string | null; siteUuid?: string | null } = {},
  home: string = CRAWLER_CORPUS_HOME,
): Promise<CrawlerCorpus | null> {
  const callerBucket = target.blogUuid ?? target.siteUuid ?? null;
  const fileName = `${writerSlug}.json`;

  // Caller's bucket first — most common case when the caller knows the blog.
  if (callerBucket) {
    const path = join(home, callerBucket, fileName);
    if (existsSync(path)) return await readAndValidate(path, writerSlug);
  }

  // The persona use case calls this without a target, but real corpora live
  // under a blog-uuid subdir (the crawl script buckets by --blog-uuid). Scan
  // the home dir's subdirectories so those are still found. Sorted, and the
  // first exact filename hit wins deterministically when the same slug
  // exists in several buckets. (Identity-scan ambiguity is different — that
  // throws; see the scan block below.)
  let bucketNames: string[] = [];
  try {
    bucketNames = (await readdir(home, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    // Home dir missing entirely = nothing crawled yet. Fall through to the
    // root-path check (also absent) and return null.
  }
  for (const bucket of bucketNames) {
    if (bucket === callerBucket) continue; // already tried above
    const path = join(home, bucket, fileName);
    if (!existsSync(path)) continue;
    return await readAndValidate(path, writerSlug);
  }

  // Last resort before the identity scan: file stored at the corpus home
  // root (older layout / manual).
  const rootPath = join(home, fileName);
  if (existsSync(rootPath)) {
    return await readAndValidate(rootPath, writerSlug);
  }

  // Identity scan: the file may be keyed by the OTHER identity form (slug
  // requested but file keyed by uuid, or vice versa). Same bucket order as
  // above; exact filename matches above always win over identity matches.
  //
  // Collect matches across ALL candidate dirs before choosing. The persona
  // use case calls this with no target, so the scan spans every blog bucket
  // under the home dir — and the same source author can legitimately be
  // crawled for two different blogs. Returning the first (sorted) hit would
  // silently load the corpus from the WRONG blog; two distinct matches are
  // an operator problem, thrown loudly below.
  const scanDirs: string[] = [];
  if (callerBucket) scanDirs.push(join(home, callerBucket));
  for (const bucket of bucketNames) {
    if (bucket !== callerBucket) scanDirs.push(join(home, bucket));
  }
  scanDirs.push(home);
  const matches: string[] = [];
  for (const dir of scanDirs) {
    matches.push(...(await findByIdentityScan(dir, writerSlug)));
  }
  if (matches.length > 1) {
    throw new Error(
      `crawler corpus identity scan for "${writerSlug}" matched ${matches.length} corpus files — the same ` +
        'author was probably crawled for two different blogs, and the loader cannot know which persona is wanted. ' +
        `Candidates: ${matches.join(', ')}. ` +
        'Re-run the crawler with --writer-slug so the file name disambiguates (see scripts/crawl-author-corpus.mjs), ' +
        'or delete the corpus that should not be used.',
    );
  }
  if (matches.length === 1) return await readAndValidate(matches[0], writerSlug);

  return null;
}

/**
 * Identity-based lookup inside one directory: read each `.json` file's
 * identity fields (without fully validating — a malformed file here just
 * doesn't match, and a matched file goes through readAndValidate's loud
 * validation next) and return every file whose identity equals the
 * requested key. Three keys count as identity:
 *   - `writerSlug`  — the crawl's STORAGE_KEY (target slug or uuid)
 *   - `authorUuid`  — the target-site author uuid
 *   - `source.authorSlug` — the SOURCE blog's author slug, so a corpus
 *     crawled for its voice can also be found by the name it was
 *     originally crawled under even when the file is keyed by target uuid
 * Files are read in sorted order for determinism. Returns ALL matches (not
 * just the first): multiple matches are the caller's signal to throw, not
 * to silently pick one. Corpora are operator-scale (a handful of files per
 * bucket), so the extra reads are negligible.
 */
async function findByIdentityScan(dir: string, key: string): Promise<string[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const matches: string[] = [];
  for (const f of files) {
    const path = join(dir, f);
    try {
      const doc = JSON.parse(await readFile(path, 'utf8')) as CrawlerDocumentShape;
      if (doc.writerSlug === key || doc.authorUuid === key || doc.source?.authorSlug === key) {
        matches.push(path);
      }
    } catch {
      // Unreadable / malformed file — not an identity match; readAndValidate
      // owns loud failure for files we actually consume.
    }
  }
  return matches;
}

async function readAndValidate(path: string, expectedSlug: string): Promise<CrawlerCorpus> {
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`crawler corpus file at ${path}: invalid JSON — ${(e as Error).message}`, { cause: e });
  }
  const doc = parseCrawlerDocument(parsed);

  const writerSlug = doc.writerSlug ?? expectedSlug;
  const articlesRaw = doc.articles ?? [];
  const articles: Article[] = [];
  for (const a of articlesRaw) {
    const mapped = mapCrawlerArticle(writerSlug, a);
    if (mapped) articles.push(mapped);
  }

  if (articles.length === 0) {
    throw new Error(`crawler corpus file at ${path}: no usable articles (every entry had empty text)`);
  }

  // Same floor as the Calliope path — sub-50-word corpora are typically test/QA
  // content, not editorial voice. Loud throw (no Calliope fallback) so the
  // operator knows to re-crawl rather than getting Calliope substituted silently.
  const avgWords =
    articles.reduce((sum, a) => sum + a.body.split(/\s+/).filter(Boolean).length, 0) / articles.length;
  if (avgWords < MIN_AVG_WORDS_PER_ARTICLE) {
    throw new Error(
      `crawler corpus at ${path}: average ${avgWords.toFixed(0)} words/article, below the ` +
        `${MIN_AVG_WORDS_PER_ARTICLE}-word editorial floor used by the Calliope path. ` +
        'Re-run the crawler with a different author URL — see scripts/crawl-author-corpus.mjs.',
    );
  }

  return {
    writerSlug,
    authorName: doc.authorName ?? null,
    articles,
    source: {
      site: doc.source?.site ?? 'unknown',
      authorUrl: doc.source?.authorUrl ?? 'unknown',
      authorSlug: doc.source?.authorSlug ?? expectedSlug,
      crawledAt: doc.source?.crawledAt ?? 'unknown',
    },
    target: {
      siteUuid: doc.target?.siteUuid ?? null,
      blogUuid: doc.target?.blogUuid ?? null,
    },
    // Re-derived from the per-article counts, not the stored profile
    // (same anti-drift rationale as the word floor). null = no article
    // carried the field (pre-signal corpus file) → "unknown", not zero.
    avgExternalLinksPerArticle: articles.every((a) => a.externalLinks === undefined)
      ? null
      : articles.reduce((sum, a) => sum + (a.externalLinks ?? 0), 0) / articles.length,
  };
}
