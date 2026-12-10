import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AppConfigService } from '../../../config/app-config.service';
import type { WebSearchPort, WebSearchResultItem } from '../../domain/ports/web-search.port';
import { WebSearchError, WebSearchNotConfiguredError } from '../../domain/errors/web-search.error';
import { isSafeHttpUrl } from './safe-url';

const DEFAULT_MAX_RESULTS = 5;
const TIMEOUT_MS = 15_000;

interface SearxngSearchResponse {
  results?: Array<{ title?: string; url?: string; content?: string }>;
}

/**
 * Free, self-hosted web search via SearXNG (see infra/searxng/) — the
 * replacement for Tavily's capped free tier. EQ talks to the instance's
 * JSON API (`GET /search?q=...&format=json`); SearXNG fans the query out
 * to upstream engines (Bing, Mojeek, Brave, DuckDuckGo, Wikipedia...) and
 * aggregates. Verified against SearXNG's documented response shape:
 * `results[].{title,url,content}` where `content` is the engine snippet
 * (absent for some engines, hence the `?? ''`).
 *
 * Two differences from Tavily the pipeline must tolerate:
 *  - SearXNG doesn't cap results server-side, so we slice client-side.
 *  - Aggregating several engines yields duplicate URLs; we dedupe so the
 *    drafting model sees distinct sources, not the same page 3 times.
 */
@Injectable()
export class SearxngSearchAdapter implements WebSearchPort {
  constructor(
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SearxngSearchAdapter.name);
  }

  async search(query: string, maxResults = DEFAULT_MAX_RESULTS): Promise<WebSearchResultItem[]> {
    const baseUrl = this.config.searxng.baseUrl;
    if (!baseUrl) {
      throw new WebSearchNotConfiguredError('SEARXNG_BASE_URL');
    }

    const url = new URL('/search', baseUrl);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    url.searchParams.set('safesearch', '0');
    url.searchParams.set('language', 'en');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (e) {
      throw new WebSearchError(`SearXNG search request failed: ${(e as Error).message}`, e);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      throw new WebSearchError(`SearXNG search returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }

    const body = (await res.json()) as SearxngSearchResponse;
    const results = body.results ?? [];

    const seen = new Set<string>();
    const items: WebSearchResultItem[] = [];
    let droppedCount = 0;
    for (const r of results) {
      if (!r.title || !r.url) {
        droppedCount++;
        continue;
      }
      // One safety check per result, up front: a non-http(s) or unparseable
      // URL must never reach an article's real sources.
      if (!isSafeHttpUrl(r.url)) {
        droppedCount++;
        continue;
      }
      // Dedupe by normalized URL: lowercase host without leading www., https
      // forced for comparison, origin+pathname with the trailing slash
      // dropped — so https://www.example.com/page, http://example.com/page
      // and https://example.com/page/ count as ONE source, not three engine
      // repeats of the same page.
      const parsed = new URL(r.url);
      const host = parsed.host.toLowerCase().replace(/^www\./, '');
      const key = `https://${host}${parsed.pathname.replace(/\/$/, '')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ title: r.title, url: r.url, content: r.content ?? '' });
      if (items.length >= maxResults) break;
    }
    if (droppedCount > 0) {
      this.logger.warn(
        { query, droppedCount },
        'SearXNG returned results with a missing title/URL or a non-http(s) URL; dropping them rather than passing them into an article as sources',
      );
    }
    return items;
  }
}
