import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  WRITER_DIRECTORY_PORT,
  type WriterDirectoryPort,
} from '../../../writer-directory/domain/ports/writer-directory.port';
import { WriterExcludedError, WriterNotFoundError } from '../../../writer-directory/domain/errors/writer-directory.error';
import { GENERATED_POSTS_PORT, type GeneratedPostsPort } from '../../domain/ports/generated-posts.port';
import { WriterInsufficientContentError } from '../../domain/errors/persona.error';
import type { WriterPersona } from '../../domain/value-objects/writer-persona.vo';
import { describeStyleVector } from '../../domain/persona-description';
import {
  isNonIndividualByline,
  MIN_AVG_WORDS_PER_ARTICLE,
  MIN_POSTS_FOR_PERSONA,
  stripHtml,
} from '../../../eq-ce/writer-corpus';
import { averageVectorsRobust, vectorizeArticle, type Article } from '../../../eq-ce/style-vector';
import { DEFAULT_EM_DASH_DENSITY_PER_200_WORDS } from '../../../drafting/domain/drafting-prompts';
import { loadCrawlerCorpus } from '../../../eq-ce/crawler-corpus';
import { computeVoiceTargets } from '../../domain/voice-targets';
import { personaConfidenceFor } from '../../domain/value-objects/writer-persona.vo';

/** Same bounded sample size as EQ-CE-10's population-wide check — a persona signal doesn't need a writer's entire history. */
const ARTICLES_PER_WRITER_SAMPLE = 20;

/**
 * Em-dash density requires a meaningful corpus sample. Below this many
 * articles, the per-writer estimate is too noisy (one heavy-em-dash piece
 * would dominate the average). Falling back to DEFAULT_EM_DASH_DENSITY
 * gives the writer a known-safe default until they have enough history
 * for a stable per-writer signal.
 */
const MIN_ARTICLES_FOR_EM_DASH_DENSITY = 5;

/**
 * Same floor as em-dash density, for the same reason: below 5 articles a
 * per-writer link average is one outlier piece away from being noise.
 */
const MIN_ARTICLES_FOR_LINK_DENSITY = MIN_ARTICLES_FOR_EM_DASH_DENSITY;

/**
 * Counts outbound external links in a raw HTML body: `<a href>` targets
 * that are absolute http(s) URLs pointing at a different hostname than
 * the body's own site. Mirrors the crawler script's countExternalLinks
 * (scripts/crawl-author-corpus.mjs) — same definition, same exclusions —
 * so crawler- and Calliope-derived personas produce comparable numbers.
 *
 * The crawler knows the article's site from the crawl URL; the Calliope path
 * doesn't get a site argument, so the internal host is inferred as the
 * MODAL hostname among the body's absolute links (nav/footer/sidebar
 * internal links always outnumber outbound ones on editorial pages).
 * Relative hrefs resolve against a placeholder host and are excluded
 * with it, so only absolute cross-host links count.
 */
export function countExternalLinksInHtml(html: string): number {
  const absolute = new Set<string>();
  const perHost = new Map<string, number>();
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["']/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    let u: URL;
    try {
      u = new URL(m[1]);
    } catch {
      continue; // relative, mailto:, javascript:, etc. — never outbound
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    absolute.add(host);
    perHost.set(host, (perHost.get(host) ?? 0) + 1);
  }
  if (absolute.size === 0) return 0;
  let internalHost: string | null = null;
  let best = 0;
  for (const [host, n] of perHost) {
    if (n > best) {
      best = n;
      internalHost = host;
    }
  }
  let count = 0;
  for (const host of absolute) {
    if (host !== internalHost) count += perHost.get(host)!;
  }
  return count;
}

/**
 * Average external links per article, or null when the corpus can't
 * support a trustworthy number. Two "unknown" cases, both null (never 0 —
 * zero is a real measurement, unknown is not):
 *   - fewer than MIN_ARTICLES_FOR_LINK_DENSITY articles (noisy average)
 *   - NO article carried a link count (e.g. crawler file written before
 *     the external-links signal existed)
 * A partially-counted corpus (some articles have the field, some don't)
 * averages over the counted ones — that's a real, if coarser, signal.
 */
export function computeAvgExternalLinksPerArticle(articles: readonly Article[]): number | null {
  if (articles.length < MIN_ARTICLES_FOR_LINK_DENSITY) return null;
  const counted = articles.filter((a) => typeof a.externalLinks === 'number');
  if (counted.length === 0) return null;
  return counted.reduce((sum, a) => sum + (a.externalLinks ?? 0), 0) / counted.length;
}

/**
 * Per-article editorial-content filter, applied to the sample BEFORE any
 * averaging on both corpus paths. The existing gates only test the
 * sample's AVERAGE word count, so one non-editorial post (a photo
 * caption, a quiz, a "watch this video" stub) pulled in with 19 solid
 * pieces passed every gate while poisoning every per-feature average it
 * was extreme on. Dropping articles individually below the same
 * MIN_AVG_WORDS_PER_ARTICLE floor writer-corpus.ts already defines for
 * the average keeps the rule in one place and one definition.
 *
 * The count is measured on the STRIPPED body (what vectorizeArticle will
 * actually see), not the raw HTML — same basis as the metric itself.
 */
export function filterEditorialSample(articles: readonly Article[]): Article[] {
  // Count on the STRIPPED body, per the docstring contract above: a corpus
  // article whose body still carries HTML markup would otherwise have its
  // word count inflated by tags/entities and a markup-heavy page with
  // little real prose could pass the editorial floor. Residual HTML does
  // not count as writing.
  return articles.filter(
    (a) => stripHtml(a.body).split(/\s+/).filter(Boolean).length >= MIN_AVG_WORDS_PER_ARTICLE,
  );
}

/**
 * Counts em-dashes in a body string. Matches:
 *   - The literal em-dash character (—, U+2014)
 *   - The HTML named entity &mdash;
 *   - The numeric entities &#8212; and &#x2014; (decimal and hex forms)
 *
 * The entity handling is for corpora whose bodies are HTML strings from
 * Calliope — without it, writers who use em-dashes via their CMS's WYSIWYG
 * editor (which often auto-converts typed "--" to "&mdash;") would have
 * their density under-counted and receive a tighter cap than their real
 * style warrants. Sentinel review WARN #4.
 *
 * Note: en-dash entities (&ndash;, &#8211;) are intentionally NOT
 * normalized to em-dashes — they're a different character and shouldn't
 * be conflated. Bare hyphens ("-") and "--" sequences are also NOT
 * counted; they're typography conventions, not em-dashes.
 */
export function countEmDashes(body: string): number {
  // Normalize em-dash entities to the literal character first, then count.
  // The regex replaces all three forms (&mdash;, &#8212;, &#x2014;) with
  // U+2014; countEmDashes then just counts the literal character.
  const normalized = body
    .replace(/&mdash;/gi, '\u2014')
    .replace(/&#8212;/g, '\u2014')
    .replace(/&#x2014;/gi, '\u2014');
  return (normalized.match(/\u2014/g) ?? []).length;
}

/**
 * Counts words in a body string AFTER stripping em-dashes. Used by
 * computeEmDashDensityPer200Words so the numerator (em-dash count) and
 * the denominator (word count) use the same tokenization — Sentinel
 * review WARN: otherwise em-dashes spaced with surrounding whitespace
 * (' — ') are counted as standalone tokens in the denominator,
 * deflating density for heavy em-dash users.
 *
 * The strip is the same normalization countEmDashes performs on the
 * numerator side (HTML entities + literal em-dash), so the two halves
 * agree. Bare hyphens and en-dashes are NOT stripped — they're
 * different tokens that happen to share the same regex class.
 */
export function countWordsAfterEmDashStrip(body: string): number {
  const stripped = body
    .replace(/&mdash;/gi, '')
    .replace(/&#8212;/g, '')
    .replace(/&#x2014;/gi, '')
    .replace(/\u2014/g, '');
  return stripped.split(/\s+/).filter(Boolean).length;
}

/**
 * Em-dash density expressed per 200 words. A writer who uses 4 em-dashes
 * in a 400-word article has density 2.0 (= 4 / (400/200)). The cap in
 * `buildCadenceRulesBlock` is round(density * 2.5), so a writer at 1.6
 * gets cap=4 (subject to the global CADENCE_EM_DASH_CEILING of 4 in
 * drafting-prompts), and a writer at 0.5 gets cap=1.
 *
 * Sentinel review WARN #4 notes that this density is **prompt-only guidance,
 * not pass-bar enforced**:
 *   - The mechanical cadence pass-bar (computePassBar) does NOT check
 *     em-dash count. It only checks paragraph_balance_cv,
 *     average_sentence_length, and average_paragraph_length.
 *   - The smoke test (scripts/smoke-test-no-ai-hallmarks.mjs) counts
 *     em-dashes in raw LLM output as a SOFT WARNING (not a fail) — see
 *     its `emDashPer200` threshold of 2 per 200 words.
 *   - The per-writer cap is rendered into the system prompt as a
 *     hard-rule sentence ("NEVER exceed N em-dashes per 200 words"),
 *     but the model is the only enforcement.
 *
 * On HTML in corpus bodies: article bodies arrive as HTML (from Calliope);
 * get-writer-persona.use-case maps them through stripHtml before they
 * reach this function. The stripHtml regex strips `<...>` tags but
 * preserves tag content, so em-dashes that survive in attribute values
 * (rare) would still be counted — that's a known minor over-count, not
 * an under-count.
 *
 * Em-dash entities: countEmDashes (defined above in this file) NORMALIZES
 * em-dash entities to the literal character before counting:
 *   &mdash; → —
 *   &#8212; → —
 *   &#x2014; → —
 * See countEmDashes's own doc for the full contract. This means em-dashes
 * stored as HTML entities in a writer's corpus ARE counted correctly, NOT
 * silently dropped — earlier doc revisions incorrectly said otherwise.
 */
export function computeEmDashDensityPer200Words(articles: readonly Article[]): number {
  if (articles.length < MIN_ARTICLES_FOR_EM_DASH_DENSITY) {
    return DEFAULT_EM_DASH_DENSITY_PER_200_WORDS;
  }
  let totalEmDashes = 0;
  let totalWords = 0;
  for (const a of articles) {
    totalEmDashes += countEmDashes(a.body);
    // Sentinel review WARN: totalWords must use the same em-dash-normalized
    // tokenization as the numerator. Otherwise em-dashes spaced with
    // surrounding whitespace (' — ') are counted as standalone tokens in
    // the denominator, deflating the density — and heavier em-dash users
    // are under-counted most, yielding a tighter cap than their real
    // style warrants. Strip the em-dashes (and entity-encoded forms)
    // before splitting into words.
    totalWords += countWordsAfterEmDashStrip(a.body);
  }
  if (totalWords === 0) {
    return DEFAULT_EM_DASH_DENSITY_PER_200_WORDS;
  }
  return (totalEmDashes / totalWords) * 200;
}

/**
 * Computes a single writer's persona: resolve their Author record,
 * apply the same exclusion/content-quality rules EQ-CE-10's population
 * gate already established (single source of truth — see
 * writer-corpus.ts), then vectorize their sampled corpus and describe it.
 *
 * Deliberately does NOT z-score/normalize the vector — normalizeVectors
 * is population-relative by design, and there is no population here,
 * just one writer. Raw feature values, described directly.
 */
@Injectable()
export class GetWriterPersonaUseCase {
  constructor(
    @Inject(WRITER_DIRECTORY_PORT) private readonly directory: WriterDirectoryPort,
    private readonly logger: PinoLogger,
    @Optional() @Inject(GENERATED_POSTS_PORT) private readonly generatedPosts?: GeneratedPostsPort,
  ) {
    this.logger.setContext(GetWriterPersonaUseCase.name);
  }

  /**
   * The writer's own posts, newest first, capped at the sample size: articles eq-ce generated are
   * dropped (a persona must not be learned from eq-ce's own output). If the records cannot be read the
   * sample is used as it is, and that is logged: a persona is still better than none.
   */
  private async ownWork<T extends { uuid: string }>(recent: T[], writerSlug: string): Promise<T[]> {
    let generated = new Set<string>();
    if (this.generatedPosts) {
      try {
        generated = await this.generatedPosts.generatedAmong(recent.map((a) => a.uuid));
      } catch (error) {
        this.logger.warn(
          { writerSlug, err: (error as Error).message },
          'could not tell which posts eq-ce generated; the persona sample may include them',
        );
      }
    }
    if (generated.size > 0) {
      this.logger.info({ writerSlug, excluded: generated.size }, 'excluded eq-ce generated posts from the persona sample');
    }
    return recent.filter((a) => !generated.has(a.uuid)).slice(0, ARTICLES_PER_WRITER_SAMPLE);
  }

  async execute(writerSlug: string): Promise<WriterPersona> {
    if (isNonIndividualByline(writerSlug)) {
      throw new WriterExcludedError(writerSlug);
    }

    // === Corpus source resolution (Phase 2 / multi-site onboarding) ===
    // Order is fixed:
    //   1. Calliope first: if the author exists on Calliope AND has >=
    //      MIN_POSTS_FOR_PERSONA posts, the persona is built from the Calliope
    //      corpus. A live corpus overrides a stale crawl once the author
    //      has real posts on the target blog.
    //   2. Otherwise, a crawler corpus file (if one resolves) is the
    //      fallback — the brand-new-site onboarding case, where the
    //      author has no Calliope uuid / too few posts yet.
    //   3. Otherwise: WriterNotFoundError (no Calliope author) or
    //      WriterInsufficientContentError (author exists but too few
    //      posts and no crawler file).
    //
    // Mixed corpora would corrupt the StyleVector (different topic
    // distributions + sample-size weighting between the two sources),
    // so a persona always comes from exactly ONE source — never mix.
    //
    // Calliope is consulted first in every case, so findAuthorBySlug runs
    // even when a crawler file will end up winning; its errors
    // propagate as before (a Calliope outage fails loudly rather than
    // silently falling back to a stale crawl).
    const author = await this.directory.findAuthorBySlug(writerSlug);

    if (author && author.postsCount >= MIN_POSTS_FOR_PERSONA) {
      const raw = await this.ownWork(
        await this.directory.listRecentArticlesWithContent(author.uuid, ARTICLES_PER_WRITER_SAMPLE * 2),
        writerSlug,
      );
      // Count outbound external links on the RAW post HTML (before
      // stripHtml destroys the hrefs). The modal-host inference inside
      // countExternalLinksInHtml substitutes for the site argument we
      // don't have on this path.
      const articles: Article[] = raw
        .filter((a) => a.content && a.content.trim().length > 0)
        .map((a) => ({
          author: author.name ?? writerSlug,
          title: a.title ?? undefined,
          body: stripHtml(a.content as string),
          publishedAt: a.publishedAt ?? undefined,
          externalLinks: countExternalLinksInHtml(a.content as string),
        }));

      if (articles.length === 0) {
        throw new WriterInsufficientContentError(writerSlug, 'no sampled posts had usable body content.');
      }

      // Per-article content filter BEFORE averaging: one quiz/caption stub
      // among 19 solid pieces would otherwise pass every gate and poison
      // the per-feature averages (see filterEditorialSample). The persona
      // sample, targets, em-dash density, and link average all come from
      // this filtered set.
      const editorial = filterEditorialSample(articles);

      const avgWords =
        editorial.length > 0
          ? editorial.reduce((sum, a) => sum + a.body.split(/\s+/).filter(Boolean).length, 0) / editorial.length
          : 0;
      if (editorial.length === 0 || avgWords < MIN_AVG_WORDS_PER_ARTICLE) {
        throw new WriterInsufficientContentError(
          writerSlug,
          `sampled posts average ${avgWords.toFixed(0)} words/article, below the ${MIN_AVG_WORDS_PER_ARTICLE}-word ` +
            'floor used to filter out non-editorial/test content (see writer-corpus.ts).',
        );
      }

      const articleVectors = editorial.map((a) => vectorizeArticle(a.body));
      // Robust aggregation for the PERSONA vector only: one atypical piece
      // must not define the writer's average voice. The drift baseline
      // (articleVectors) keeps raw per-article values — it measures the
      // writer's real spread, outliers included.
      const styleVector = averageVectorsRobust(articleVectors);
      const emDashDensityPer200Words = computeEmDashDensityPer200Words(editorial);

      return {
        writerSlug,
        writerName: author.name,
        articleCount: editorial.length,
        styleVector,
        description: describeStyleVector(styleVector),
        articleVectors,
        emDashDensityPer200Words,
        externalLinksPerArticle: computeAvgExternalLinksPerArticle(editorial),
        voiceTargets: computeVoiceTargets(editorial),
        confidence: personaConfidenceFor(editorial.length),
        corpusSource: 'calliope',
        crawlerMetadata: null,
      };
    }

    // === Crawler fallback path (brand-new-site onboarding) ===
    const crawlerCorpus = await loadCrawlerCorpus(writerSlug);
    if (crawlerCorpus) {
      this.logger.info(
        { writerSlug, articleCount: crawlerCorpus.articles.length, crawledAt: crawlerCorpus.source.crawledAt },
        'persona built from CRAWLER corpus (Calliope author missing or below post floor)',
      );
      // Same per-article editorial filter as the Calliope path — a
      // hand-seeded crawler file can contain stubs too.
      const crawlerArticles = filterEditorialSample(crawlerCorpus.articles);
      if (crawlerArticles.length === 0) {
        throw new WriterInsufficientContentError(
          writerSlug,
          'crawler corpus had no article above the per-article editorial word floor.',
        );
      }
      const articleVectors = crawlerArticles.map((a) => vectorizeArticle(a.body));
      const styleVector = averageVectorsRobust(articleVectors);
      const emDashDensityPer200Words = computeEmDashDensityPer200Words(crawlerArticles);
      return {
        writerSlug,
        writerName: crawlerCorpus.authorName,
        articleCount: crawlerArticles.length,
        styleVector,
        description: describeStyleVector(styleVector),
        articleVectors,
        emDashDensityPer200Words,
        externalLinksPerArticle: computeAvgExternalLinksPerArticle(crawlerArticles),
        voiceTargets: computeVoiceTargets(crawlerArticles),
        confidence: personaConfidenceFor(crawlerArticles.length),
        corpusSource: 'crawler',
        crawlerMetadata: crawlerCorpus.source,
      };
    }

    // Neither source viable — the specific error depends on why Calliope failed.
    if (!author) {
      throw new WriterNotFoundError(writerSlug);
    }
    throw new WriterInsufficientContentError(
      writerSlug,
      `only ${author.postsCount} posts on record; need >= ${MIN_POSTS_FOR_PERSONA} for a meaningful style signal. ` +
        'Tip: if this is a brand-new author on a brand-new site, run the ' +
        '"Crawl Author Corpus" dashboard tile to seed a local corpus first, then re-draft.',
    );
  }
}
