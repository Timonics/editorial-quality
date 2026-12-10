/* eslint-disable @typescript-eslint/unbound-method -- well-known false positive: expect(mock.method).toHaveBeenCalled() references the method without calling it, which this rule can't distinguish from a real unbound-`this` bug on a jest mock. */
import { SearxngSearchAdapter } from './searxng-search.adapter';
import { WebSearchNotConfiguredError } from '../../domain/errors/web-search.error';
import type { AppConfigService } from '../../../config/app-config.service';
import type { PinoLogger } from 'nestjs-pino';

function fakeLogger(): PinoLogger {
  const fake: Pick<PinoLogger, 'setContext' | 'info' | 'warn' | 'error' | 'debug'> = {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return fake as unknown as PinoLogger;
}

function buildAdapter(baseUrl: string | undefined) {
  const config: Pick<AppConfigService, 'searxng'> = { searxng: { baseUrl } };
  const logger = fakeLogger();
  return { adapter: new SearxngSearchAdapter(config as AppConfigService, logger), logger };
}

function mockFetchJson(payload: unknown, ok = true, status = 200) {
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status,
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(JSON.stringify(payload)),
  });
}

describe('SearxngSearchAdapter', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('throws WebSearchNotConfiguredError when SEARXNG_BASE_URL is unset', async () => {
    global.fetch = jest.fn();
    const { adapter } = buildAdapter(undefined);
    await expect(adapter.search('some query')).rejects.toThrow(WebSearchNotConfiguredError);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('passes through real http/https result URLs and fills missing content with empty string', async () => {
    mockFetchJson({
      results: [
        { title: 'Real article', url: 'https://example.com/real-article', content: 'snippet' },
        { title: 'No snippet', url: 'http://example.org/no-snippet' },
      ],
    });

    const { adapter } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query');

    expect(results).toHaveLength(2);
    expect(results.map((r) => r.url)).toEqual(['https://example.com/real-article', 'http://example.org/no-snippet']);
    expect(results[1].content).toBe('');
  });

  it('dedupes the same page arriving from multiple engines and URL spellings', async () => {
    mockFetchJson({
      results: [
        { title: 'Via Bing', url: 'https://example.com/page', content: 'a' },
        { title: 'Via Mojeek', url: 'https://example.com/page', content: 'b' },
        { title: 'Trailing slash variant', url: 'https://example.com/page/', content: 'c' },
        { title: 'WWW variant', url: 'https://www.example.com/page', content: 'd' },
        { title: 'HTTP variant', url: 'http://example.com/page', content: 'e' },
        { title: 'Other page', url: 'https://example.com/other', content: 'f' },
      ],
    });

    const { adapter } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query');

    expect(results.map((r) => r.url)).toEqual(['https://example.com/page', 'https://example.com/other']);
  });

  it('counts results dropped for a missing or non-http(s) URL in the warning log', async () => {
    mockFetchJson({
      results: [
        { title: 'No URL at all', content: 'a' },
        { title: 'Empty URL', url: '', content: 'b' },
        { title: 'Unsafe', url: "javascript:alert('x')", content: 'c' },
        { title: 'Real article', url: 'https://example.com/real-article', content: 'd' },
      ],
    });

    const { adapter, logger } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query');

    expect(results).toHaveLength(1);
    expect(results[0].url).toBe('https://example.com/real-article');
    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.objectContaining({ droppedCount: 3 }),
      expect.any(String),
    );
  });

  it('respects maxResults after dedupe', async () => {
    mockFetchJson({
      results: Array.from({ length: 10 }, (_, i) => ({
        title: `Result ${i}`,
        url: `https://example.com/r${i}`,
        content: 'x',
      })),
    });

    const { adapter } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query', 3);

    expect(results).toHaveLength(3);
  });

  it('drops a javascript: URL rather than passing it through as a real source', async () => {
    mockFetchJson({
      results: [
        { title: 'Malicious', url: "javascript:alert('x')", content: 'body' },
        { title: 'Real article', url: 'https://example.com/real-article', content: 'body' },
      ],
    });

    const { adapter, logger } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query');

    expect(results).toHaveLength(1);
    expect(results[0].url).toBe('https://example.com/real-article');
    expect(jest.mocked(logger.warn)).toHaveBeenCalled();
  });

  it('drops a malformed (unparseable) URL rather than throwing', async () => {
    mockFetchJson({
      results: [{ title: 'Broken', url: 'not a url at all', content: 'body' }],
    });

    const { adapter } = buildAdapter('http://localhost:8080');
    const results = await adapter.search('some query');

    expect(results).toHaveLength(0);
  });

  it('throws WebSearchError on a non-OK HTTP response', async () => {
    mockFetchJson({ error: 'Not Found' }, false, 404);

    const { adapter } = buildAdapter('http://localhost:8080');
    await expect(adapter.search('some query')).rejects.toThrow(/SearXNG search returned HTTP 404/);
  });

  it('requests the JSON format against the configured base URL', async () => {
    mockFetchJson({ results: [] });

    const { adapter } = buildAdapter('https://search.internal.example.com');
    await adapter.search('my query words');

    const calledUrl = new URL(jest.mocked(global.fetch).mock.calls[0][0] as string);
    expect(calledUrl.origin).toBe('https://search.internal.example.com');
    expect(calledUrl.pathname).toBe('/search');
    expect(calledUrl.searchParams.get('q')).toBe('my query words');
    expect(calledUrl.searchParams.get('format')).toBe('json');
  });
});
