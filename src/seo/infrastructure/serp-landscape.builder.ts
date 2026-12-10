import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { WEB_SEARCH_PORT, type WebSearchPort } from '../../drafting/domain/ports/web-search.port';
import type { SerpLandscapeBuilderPort } from '../domain/ports/serp-landscape.port';
import { buildSerpLandscape, SERP_TOP_N, type SerpLandscape } from '../domain/serp-landscape';
import { fetchPageHtml } from './fetch-page-html';

/**
 * SerpLandscapeBuilderPort on top of SearXNG + raw page fetches
 * (Mechanism A, step 3). One search for the target query, one best-effort
 * fetch per top result (all fetches in parallel, each with the snippet
 * fallback), then the pure buildSerpLandscape ranking. Contract from the
 * port: NEVER throws, null on any failure — a missing SearXNG or a wave of
 * refused fetches downgrades the job to "no measured landscape" (and thus
 * no SEO coverage metrics), never to a failed draft.
 */
@Injectable()
export class SerpLandscapeBuilder implements SerpLandscapeBuilderPort {
  constructor(
    @Inject(WEB_SEARCH_PORT) private readonly webSearch: WebSearchPort,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SerpLandscapeBuilder.name);
  }

  async buildForQuery(query: string): Promise<SerpLandscape | null> {
    let items;
    try {
      items = await this.webSearch.search(query, SERP_TOP_N);
    } catch (e) {
      this.logger.warn(
        { err: (e as Error).message, query },
        'SERP landscape search failed; proceeding without a measured landscape (best-effort enhancement)',
      );
      return null;
    }
    if (items.length === 0) {
      this.logger.warn({ query }, 'SERP landscape search returned zero results; proceeding without a measured landscape');
      return null;
    }

    const allowedUrls = items.map((i) => i.url);
    // Sentinel review: unbounded Promise.all would launch SERP_TOP_N
    // fetches at once, and many concurrent drafts would multiply that
    // into a wave of outbound fetches from one source IP (429s, memory,
    // blocklist risk). Cap in-flight page fetches per measurement with a
    // small worker pool; per-fetch timeout still bounds wall clock.
    const PAGE_FETCH_CONCURRENCY = 3;
    const fetchedPages = new Map<string, string>();
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(PAGE_FETCH_CONCURRENCY, items.length) }, async () => {
        while (next < items.length) {
          const item = items[next++];
          const page = await fetchPageHtml(item.url, allowedUrls);
          if (page.ok) {
            fetchedPages.set(item.url, page.html);
          } else {
            // Snippet fallback is by design — log at debug so a datacenter-IP
            // wave of 403s doesn't drown the warn log, but the per-page
            // reason stays available at debug level.
            this.logger.debug({ url: item.url, err: page.error }, 'SERP page fetch failed; using snippet fallback');
          }
        }
      }),
    );

    const landscape = buildSerpLandscape(query, items, fetchedPages);
    this.logger.info(
      { query, results: landscape.results.length, fetched: landscape.results.filter((r) => r.fetched).length, subtopics: landscape.subtopics.length },
      'SERP landscape measured',
    );
    return landscape;
  }
}
