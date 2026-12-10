#!/usr/bin/env node
/**
 * One-time (re-runnable) author-corpus crawler for EQ.
 *
 * Crawls a real author's article archive on a SOURCE site (e.g. a personal
 * finance blog), extracts the article text, computes the same writer
 * profile the drafting pipeline uses (18-dimension StyleVector, NL style
 * description, em-dash density), and saves everything to disk:
 *
 *   ~/.eq-ce/corpus/<target>/<authorSlug>.json
 *
 * Re-run it any time to refresh the corpus — the file is overwritten.
 *
 * Nothing is hardcoded: the source author URL is a CLI flag, and the
 * TARGET site identity (where articles will eventually be drafted) comes
 * from --site-uuid/--blog-uuid or EQ_CE_SITE_UUID/EQ_CE_BLOG_UUID. The
 * blog uuid has a single canonical source — CALLIOPE_BLOG_ID — which the
 * crawler falls back to when neither the flag nor EQ_CE_BLOG_UUID is set,
 * so an operator configures one blog uuid for the whole pipeline. The
 * corpus FILE is keyed by the TARGET author identity (--writer-slug /
 * --author-uuid, or EQ_CE_AUTHOR_UUID) — the source-site slug (e.g. the
 * external blog's /author/<slug>/) is kept as metadata only, because the
 * draft flow resolves the writer by the target site's author slug/uuid,
 * not the source site's. Falls back to the source slug when no target
 * identity is given.
 *
 * Usage:
 *   node scripts/crawl-author-corpus.mjs \
 *     --author-url https://www.thepennyhoarder.com/author/<slug>/ \
 *     --writer-slug <target-author-slug> [--author-uuid <target-uuid>] \
 *     [--site-uuid <uuid>] [--blog-uuid <uuid>]
 *     [--max-articles 20] [--max-archive-pages 8] [--delay-ms 1500]
 *
 * Requires `npm run build` first (reuses the compiled style-vector /
 * persona code from dist/ so the profile is computed by exactly the same
 * code the pipeline uses).
 *
 * Politeness: one fetch at a time with a delay between requests, an
 * identifiable UA, and a bounded page/article count — this is a sampled
 * style signal, not a full-site mirror.
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract } from '@extractus/article-extractor';

const require = createRequire(import.meta.url);
const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The profile must be computed by the SAME code the pipeline uses, not a
// re-implementation — so we require the compiled sources of truth.
const { vectorizeArticle, averageVectors } = require(path.join(rootDir, 'dist/eq-ce/style-vector.js'));
const { describeStyleVector } = require(path.join(rootDir, 'dist/persona/domain/persona-description.js'));
const { computeEmDashDensityPer200Words } = require(path.join(rootDir, 'dist/persona/application/use-cases/get-writer-persona.use-case.js'));
const { stripHtml, MIN_POSTS_FOR_PERSONA, MIN_AVG_WORDS_PER_ARTICLE } = require(path.join(rootDir, 'dist/eq-ce/writer-corpus.js'));

// Best-effort repo-root .env load so the EQ_CE_* vars can live there
// instead of being exported every time.
// override: true because the dashboard relay (and other spawn parents) can
// inherit empty-string EQ_CE_* placeholders; dotenv's default no-override
// would then keep the empty values and the crawl would key its corpus to ''
// instead of the real uuids. For this one-shot CLI tool the repo .env is
// the declared source of truth.
try {
  const dotenv = await import('dotenv');
  dotenv.config({ path: path.join(rootDir, '.env'), override: true });
} catch {
  // dotenv unavailable — rely on the real environment.
}

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--(.+)$/.exec(argv[i]);
    if (m) args[m[1]] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const authorUrlRaw = args['author-url'];
if (!authorUrlRaw || typeof authorUrlRaw !== 'string') {
  console.error('Missing --author-url <author archive page URL>');
  console.error('Example: node scripts/crawl-author-corpus.mjs --author-url https://www.thepennyhoarder.com/author/someone/');
  process.exit(1);
}

const MAX_ARTICLES = Number(args['max-articles'] ?? 20);
const MAX_ARCHIVE_PAGES = Number(args['max-archive-pages'] ?? 8);
const DELAY_MS = Number(args['delay-ms'] ?? 1500);
const WORKSPACE = typeof args['workspace'] === 'string' ? args['workspace'] : path.join(os.homedir(), '.eq-ce');
const SITE_UUID = typeof args['site-uuid'] === 'string' ? args['site-uuid'] : process.env.EQ_CE_SITE_UUID ?? null;
// Canonical blog uuid: CALLIOPE_BLOG_ID is the one var an operator sets for
// the whole pipeline (publishing + corpus bucket). EQ_CE_BLOG_UUID remains
// as a legacy override; the --blog-uuid flag wins over both. When the
// legacy var is unset and the corpus lands under CALLIOPE_BLOG_ID, surface
// the substitution on stderr so an operator who later un-sets
// EQ_CE_BLOG_UUID doesn't silently re-route their corpus to a different
// bucket than they expected. Sentinel review.
const BLOG_UUID =
  typeof args['blog-uuid'] === 'string'
    ? args['blog-uuid']
    : (process.env.EQ_CE_BLOG_UUID ?? process.env.CALLIOPE_BLOG_ID ?? null);
if (
  typeof args['blog-uuid'] !== 'string' &&
  !process.env.EQ_CE_BLOG_UUID &&
  process.env.CALLIOPE_BLOG_ID
) {
  console.warn(
    `[crawl-author-corpus] EQ_CE_BLOG_UUID is unset; corpus will be written under CALLIOPE_BLOG_ID (${process.env.CALLIOPE_BLOG_ID}). Pass --blog-uuid or set EQ_CE_BLOG_UUID explicitly to override.`,
  );
}
// Target-side author identity — what the corpus file is keyed by. The
// source slug remains only as document metadata.
const WRITER_SLUG = typeof args['writer-slug'] === 'string' ? args['writer-slug'] : null;
const AUTHOR_UUID = typeof args['author-uuid'] === 'string' ? args['author-uuid'] : process.env.EQ_CE_AUTHOR_UUID ?? null;
// Display-name override. The byline on the crawled (source) site is not
// necessarily the name the target blog knows this author by — the operator
// passes the target-site name explicitly. Falls back to the first extracted
// byline, then the source slug.
const WRITER_NAME = typeof args['writer-name'] === 'string' ? args['writer-name'] : null;

const authorUrl = new URL(authorUrlRaw);
const SOURCE_SITE = authorUrl.hostname;
const SOURCE_AUTHOR_SLUG = authorUrl.pathname.replace(/\/+$/, '').split('/').pop();
if (!SOURCE_AUTHOR_SLUG) {
  console.error(`Could not derive an author slug from ${authorUrlRaw} — expected a path like /author/<slug>/`);
  process.exit(1);
}
// The name the draft flow will look this corpus up by: target slug, then
// target uuid, then the source slug (so older invocations keep working).
const STORAGE_KEY = WRITER_SLUG ?? AUTHOR_UUID ?? SOURCE_AUTHOR_SLUG;

// ---------------------------------------------------------------------------
// Polite fetch
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'eq-ce-corpus-bot/1.0 (one-time style research by site operator)';

async function fetchHtml(url) {
  await sleep(DELAY_MS);
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ---------------------------------------------------------------------------
// Archive parsing: collect article-page links across the author archive
// ---------------------------------------------------------------------------

// Path patterns that are never article pages on a typical editorial site.
const NON_ARTICLE_RE = /\/(author|tag|tags|category|categories|page|feed|wp-json|wp-content|about|contact|privacy|terms|advertise|advertising|newsletter|search|sitemap|jobs|shop|store)(\/|$)/i;
const FILE_EXT_RE = /\.(jpe?g|png|gif|webp|svg|ico|css|js|pdf|zip|xml)(\?|$)/i;
// Archive-listing links across themes reliably carry a title-ish class —
// verified on thepennyhoarder.com (`author-post-title-link`), the initial
// motivation for preferring markup signals over raw URL shape (section
// landing pages like /make-money/side-gigs/ are indistinguishable from
// article URLs by path alone, and their extracted "articles" pollute the
// corpus with nav blurbs).
const TITLE_CLASS_RE = /post-title|entry-title|article-title|title-link/i;
// Gawker/Kinja article URLs are a single path segment ending in a long
// numeric ID (e.g. kotaku.com/<slug>-2000737999, also gizmodo/jalopnik/…).
// Their listing anchors carry no title-ish class and the articles sit at
// root depth, so the depth filter below exempts this well-known shape.
// The slug prefix is also required (lowercase letter + -) — Kinja IDs
// are always <adjective-noun>-NNN, never <noun>-NNN where the noun
// itself happens to be a number (e.g. /page-1234567, /clearance-2000000).
// This is the lighter-touch mitigation; a stricter gate would also
// allowlist the host. Sentinel review.
const KINJA_ID_RE = /^[a-z][a-z0-9-]*-\d{7,}$/i;

function collectArticleLinks(html, pageUrl) {
  const anchors = [];
  const anchorRe = /<a\b[^>]*>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const tag = m[0];
    const hrefM = /href=["']([^"']+)["']/i.exec(tag);
    if (!hrefM) continue;
    const classM = /class=["']([^"']*)["']/i.exec(tag);
    // Heading-wrapped fallback signal: an <h1-4> opened after the last
    // heading close in the ~120 chars before this anchor.
    const before = html.slice(Math.max(0, m.index - 120), m.index);
    const heading = before.lastIndexOf('<h') > before.lastIndexOf('</h');
    anchors.push({ href: hrefM[1], classAttr: classM?.[1] ?? '', heading });
  }

  // Strategy cascade: title-class links → heading-wrapped links → generic
  // URL-shape heuristics (with a loud warning, since that tier collects
  // section/nav pages on some themes).
  let strategy = 'title-class';
  let picked = anchors.filter((a) => TITLE_CLASS_RE.test(a.classAttr));
  if (picked.length === 0) {
    strategy = 'heading';
    picked = anchors.filter((a) => a.heading);
  }
  if (picked.length === 0) {
    strategy = 'generic-url-shape';
    picked = anchors;
    console.warn('  no listing markup recognised — falling back to generic URL-shape heuristics; extracted "articles" may include section pages, review before trusting the profile');
  }

  const pageHost = new URL(pageUrl).hostname;
  const seen = new Set();
  const links = [];
  for (const { href } of picked) {
    let u;
    try {
      u = new URL(href, pageUrl);
    } catch {
      continue;
    }
    if (u.hostname !== pageHost) continue;
    const pathname = u.pathname.replace(/\/+$/, '');
    const segments = pathname.split('/').filter(Boolean);
    // Article pages live at least one level deep — EXCEPT single-segment
    // Kinja/Gawker URLs whose segment ends in the numeric article ID.
    if (segments.length < 2 && !(segments.length === 1 && KINJA_ID_RE.test(segments[0] ?? ''))) continue;
    if (NON_ARTICLE_RE.test(pathname)) continue;
    if (FILE_EXT_RE.test(pathname)) continue;
    const key = pathname.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(`https://${u.hostname}${pathname}/`);
  }
  return { links, strategy };
}

async function gatherArticleUrls() {
  const base = `${authorUrl.origin}${authorUrl.pathname.replace(/\/+$/, '')}/`;
  const seen = new Set();
  const urls = [];

  for (let page = 1; page <= MAX_ARCHIVE_PAGES; page += 1) {
    const pageUrl = page === 1 ? base : `${base}page/${page}/`;
    let html;
    try {
      html = await fetchHtml(pageUrl);
    } catch (e) {
      // A missing page N just means the archive is exhausted.
      console.log(`archive page ${page}: ${e.message} — stopping pagination`);
      break;
    }
    const { links: found, strategy } = collectArticleLinks(html, pageUrl);
    const fresh = found.filter((u) => !seen.has(u));
    for (const u of fresh) {
      seen.add(u);
      urls.push(u);
    }
    console.log(`archive page ${page} (${strategy} strategy): ${fresh.length} new article links (${urls.length} total)`);
    if (urls.length >= MAX_ARTICLES) break;
    if (fresh.length === 0 && page > 1) break; // no more content
    if (fresh.length === 0 && page === 1) {
      console.error('No article links found on the author archive page — check the URL is a real author archive.');
      process.exit(1);
    }
  }
  return urls.slice(0, MAX_ARTICLES);
}

// ---------------------------------------------------------------------------
// Extract + profile
// ---------------------------------------------------------------------------

const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

/**
 * Counts outbound external links in an article's raw HTML: anchor tags
 * whose href is http(s) and points at a DIFFERENT hostname than the
 * article's own site. Internal navigation (same-site links, anchors,
 * mailto) doesn't count — the persona signal we want is "does this
 * writer send readers to outside sources", which is a voice trait
 * (citation habit), not a site-structure artifact.
 */
function countExternalLinks(html, articleUrl) {
  let host;
  try {
    host = new URL(articleUrl).hostname.replace(/^www\./, '');
  } catch {
    return 0;
  }
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["']/gi;
  let count = 0;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    let u;
    try {
      u = new URL(m[1], articleUrl);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    if (u.hostname.replace(/^www\./, '') === host) continue;
    count += 1;
  }
  return count;
}

async function extractArticles(urls) {
  const articles = [];
  for (const url of urls) {
    await sleep(DELAY_MS);
    let data;
    try {
      data = await extract(url);
    } catch (e) {
      console.warn(`  skip ${url}: extraction failed (${e.message})`);
      continue;
    }
    if (!data || !data.content) {
      console.warn(`  skip ${url}: extractor returned no content`);
      continue;
    }
    const text = stripHtml(data.content).trim();
    if (wordCount(text) < 50) {
      console.warn(`  skip ${url}: only ${wordCount(text)} words extracted — probably not an article body`);
      continue;
    }
    articles.push({
      title: data.title ?? null,
      url,
      publishedAt: data.published ?? null,
      authorName: data.author ?? null,
      text,
      // Outbound external-link count from the raw HTML (the stripped
      // `text` loses hrefs). Feeds the persona's externalLinksPerArticle
      // signal — a soft, corpus-derived hint in the drafting prompt.
      externalLinks: countExternalLinks(data.content, url),
    });
    const last = articles[articles.length - 1];
    console.log(`  ok ${articles.length}/${urls.length}: "${last.title ?? url}" (${wordCount(text)} words, ${last.externalLinks} external links)`);
  }
  return articles;
}

function buildProfile(articles) {
  const bodies = articles.map((a) => ({ author: STORAGE_KEY, title: a.title ?? undefined, body: a.text, publishedAt: a.publishedAt ?? undefined }));
  const articleVectors = bodies.map((a) => vectorizeArticle(a.body));
  const styleVector = averageVectors(articleVectors);
  const totalWords = bodies.reduce((n, a) => n + wordCount(a.body), 0);
  const avgWordsPerArticle = Math.round(totalWords / bodies.length);
  const totalExternalLinks = articles.reduce((n, a) => n + (a.externalLinks ?? 0), 0);
  return {
    styleVector,
    articleVectors,
    description: describeStyleVector(styleVector),
    emDashDensityPer200Words: Number(computeEmDashDensityPer200Words(bodies).toFixed(3)),
    avgWordsPerArticle,
    avgExternalLinksPerArticle: Number((totalExternalLinks / articles.length).toFixed(2)),
    externalLinksPer1000Words: Number(((totalExternalLinks / totalWords) * 1000).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

console.log(`Crawling author archive: ${authorUrl.origin}${authorUrl.pathname}`);
console.log(`Source site: ${SOURCE_SITE} · source slug: ${SOURCE_AUTHOR_SLUG} · corpus key: ${STORAGE_KEY}${AUTHOR_UUID ? ` (uuid ${AUTHOR_UUID})` : ''} · target siteUuid: ${SITE_UUID ?? '(none)'} · blogUuid: ${BLOG_UUID ?? '(none)'}`);

const urls = await gatherArticleUrls();
if (urls.length < MIN_POSTS_FOR_PERSONA) {
  console.error(`Only found ${urls.length} article URLs; need >= ${MIN_POSTS_FOR_PERSONA} for a meaningful style signal.`);
  process.exit(1);
}

console.log(`\nExtracting ${urls.length} articles (delay ${DELAY_MS}ms between fetches)...`);
const articles = await extractArticles(urls);

if (articles.length < MIN_POSTS_FOR_PERSONA) {
  console.error(`Only ${articles.length} usable articles (>= ${MIN_POSTS_FOR_PERSONA} required) — see skips above.`);
  process.exit(1);
}

const avgWords = articles.reduce((n, a) => n + wordCount(a.text), 0) / articles.length;
if (avgWords < MIN_AVG_WORDS_PER_ARTICLE) {
  console.error(`Articles average ${Math.round(avgWords)} words, below the ${MIN_AVG_WORDS_PER_ARTICLE}-word editorial floor — refusing to build a persona from non-editorial content.`);
  process.exit(1);
}

const profile = buildProfile(articles);
const document = {
  // Target-side identity — what the draft flow resolves this corpus by.
  writerSlug: STORAGE_KEY,
  authorUuid: AUTHOR_UUID,
  // Display name: explicit operator override wins — the byline on the
  // crawled source site is not necessarily the name the target blog
  // knows this author by (the crawler path bypasses Calliope, so the target
  // Author record can't supply it later). Falls back to the first
  // extracted byline, then the source slug.
  authorName: WRITER_NAME ?? articles.map((a) => a.authorName).find(Boolean) ?? SOURCE_AUTHOR_SLUG,
  source: {
    site: SOURCE_SITE,
    authorUrl: authorUrl.origin + authorUrl.pathname,
    authorSlug: SOURCE_AUTHOR_SLUG,
    crawledAt: new Date().toISOString(),
  },
  target: { siteUuid: SITE_UUID, blogUuid: BLOG_UUID },
  articles,
  profile,
};

const targetKey = BLOG_UUID ?? SITE_UUID ?? SOURCE_SITE;
const outDir = path.join(WORKSPACE, 'corpus', targetKey);
const outFile = path.join(outDir, `${STORAGE_KEY}.json`);
await mkdir(outDir, { recursive: true });
await writeFile(outFile, JSON.stringify(document, null, 2), { encoding: 'utf-8', mode: 0o600 });

console.log(`\nSaved corpus profile (${articles.length} articles, avg ${profile.avgWordsPerArticle} words):`);
console.log(`  ${outFile}`);
console.log(`\nStyle: ${profile.description}`);
console.log(`Em-dash density: ${profile.emDashDensityPer200Words} per 200 words (pipeline cap derives from this)`);
console.log(`External links: avg ${profile.avgExternalLinksPerArticle}/article (${profile.externalLinksPer1000Words} per 1,000 words) — a soft prompt signal, not a quota`);
console.log(`\nRefresh anytime by rerunning this command — the file is overwritten.`);
