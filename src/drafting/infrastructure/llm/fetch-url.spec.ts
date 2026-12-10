import { fetchAndExtract, htmlToText, isFetchAllowed } from './fetch-url-content';

describe('isFetchAllowed (fetch_url allowlist)', () => {
  const ALLOWED = ['https://example.com/story', 'https://blog.site.org/post?x=1'];

  it('allows an exact URL from the session search results', () => {
    expect(isFetchAllowed('https://example.com/story', ALLOWED)).toBe(true);
  });

  it('allows the same URL with a hash fragment appended', () => {
    expect(isFetchAllowed('https://example.com/story#section-2', ALLOWED)).toBe(true);
  });

  it('allows the same URL with a trailing slash', () => {
    expect(isFetchAllowed('https://example.com/story/', ALLOWED)).toBe(true);
  });

  it('preserves the query string — a changed query is a different URL', () => {
    expect(isFetchAllowed('https://blog.site.org/post?x=2', ALLOWED)).toBe(false);
  });

  it('REJECTS a different path on an allowed origin (SSRF guard is full-URL, not origin)', () => {
    expect(isFetchAllowed('https://example.com/admin/internal', ALLOWED)).toBe(false);
    expect(isFetchAllowed('https://blog.site.org/', ALLOWED)).toBe(false);
  });

  it('rejects internal/metadata addresses even if somehow listed', () => {
    expect(isFetchAllowed('http://169.254.169.254/latest/meta-data', [])).toBe(false);
    expect(isFetchAllowed('http://localhost:3000/', [])).toBe(false);
    expect(isFetchAllowed('file:///etc/passwd', [])).toBe(false);
    // Exact-listed but private — the allowlist must not override the guard.
    expect(isFetchAllowed('http://169.254.169.254/latest/meta-data', ['http://169.254.169.254/latest/meta-data'])).toBe(false);
    expect(isFetchAllowed('http://127.0.0.1:3000/health', ['http://127.0.0.1:3000/health'])).toBe(false);
    expect(isFetchAllowed('http://192.168.1.1/admin', ['http://192.168.1.1/admin'])).toBe(false);
  });

  it('rejects malformed URLs', () => {
    expect(isFetchAllowed('not a url', ALLOWED)).toBe(false);
    expect(isFetchAllowed('', ALLOWED)).toBe(false);
  });
});

describe('htmlToText', () => {
  it('removes script/style/noscript blocks entirely', () => {
    const html = '<p>Real content.</p><script>var x = 1;</script><style>.a{color:red}</style><noscript>NS</noscript>';
    const text = htmlToText(html);
    expect(text).toContain('Real content.');
    expect(text).not.toContain('var x');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('NS');
  });

  it('strips tags but keeps the text, with block-level boundaries as newlines', () => {
    const html = '<html><body><h1>Title</h1><p>First <b>bold</b> paragraph.</p><p>Second.</p></body></html>';
    const text = htmlToText(html);
    expect(text).toContain('Title');
    expect(text).toContain('First bold paragraph.');
    expect(text).toContain('Second.');
    expect(text).not.toContain('<');
  });

  it('unescapes common entities and collapses whitespace', () => {
    const html = '<p>Rockstar &amp; Co. &lt;said&gt; &quot;hi&quot; &#39;there&#39;&nbsp;&nbsp;  end</p>';
    const text = htmlToText(html);
    expect(text).toContain('Rockstar & Co. <said> "hi" \'there\' end');
  });

  it('removes HTML comments', () => {
    expect(htmlToText('<p>a</p><!-- hidden --><p>b</p>')).not.toContain('hidden');
  });
});

describe('fetchAndExtract', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function mockResponse(body: string, status = 200): Response {
    const chunks = [new TextEncoder().encode(body)];
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 404 ? 'Not Found' : 'OK',
      body: { getReader: () => readableFromChunks(chunks) },
    } as unknown as Response;
  }

  function readableFromChunks(chunks: Uint8Array[]) {
    let i = 0;
    return {
      read(): Promise<{ done: boolean; value?: Uint8Array }> {
        if (i < chunks.length) return Promise.resolve({ done: false, value: chunks[i++] });
        return Promise.resolve({ done: true });
      },
      releaseLock() {},
      cancel() {},
    };
  }

  it('fetches, strips HTML and returns cleaned text', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      mockResponse('<html><body><p>The official statement confirms the date.</p><script>bad()</script></body></html>'),
    );

    const result = await fetchAndExtract('https://example.com/story');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toContain('The official statement confirms the date.');
      expect(result.text).not.toContain('bad()');
      expect(result.truncated).toBe(false);
    }
  });

  it('reports non-2xx as an error string, not a throw', async () => {
    global.fetch = jest.fn().mockResolvedValue(mockResponse('nope', 404));
    const result = await fetchAndExtract('https://example.com/missing');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('404');
  });

  it('reports network failure as an error string, not a throw', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const result = await fetchAndExtract('https://example.com/down');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('ECONNREFUSED');
  });

  it('marks long content as truncated and caps the returned text', async () => {
    const longPage = `<p>${'word '.repeat(20_000)}</p>`;
    global.fetch = jest.fn().mockResolvedValue(mockResponse(longPage));
    const result = await fetchAndExtract('https://example.com/long');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.truncated).toBe(true);
      expect(result.text.length).toBeLessThanOrEqual(8 * 1024);
    }
  });
});

describe('fetchAndExtract retry (429/5xx backoff, 2026-10-23)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function mockResponse(body: string, status = 200): Response {
    const chunks = [new TextEncoder().encode(body)];
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 429 ? 'Too Many Requests' : status === 500 ? 'Internal Server Error' : 'OK',
      body: { getReader: () => readableFromChunks(chunks) },
    } as unknown as Response;
  }

  function readableFromChunks(chunks: Uint8Array[]) {
    let i = 0;
    return {
      read(): Promise<{ done: boolean; value?: Uint8Array }> {
        if (i < chunks.length) return Promise.resolve({ done: false, value: chunks[i++] });
        return Promise.resolve({ done: true });
      },
      releaseLock() {},
      cancel() {},
    };
  }

  it('retries on 429 and succeeds on the next attempt', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse('rate limited', 429))
      .mockResolvedValueOnce(mockResponse('<p>Recovered page text.</p>'));
    const result = await fetchAndExtract('https://support.google.com/example', { retryDelaysMs: [1, 1] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.text).toContain('Recovered page text');
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(2);
  });

  it('gives up after 3 failed attempts and reports the HTTP error', async () => {
    global.fetch = jest.fn().mockResolvedValue(mockResponse('still limited', 429));
    const result = await fetchAndExtract('https://support.google.com/example', { retryDelaysMs: [1, 1] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('429');
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(3);
  });

  it('does NOT retry permanent 4xx errors (404 fails in one attempt)', async () => {
    global.fetch = jest.fn().mockResolvedValue(mockResponse('gone', 404));
    const result = await fetchAndExtract('https://example.com/missing', { retryDelaysMs: [1, 1] });
    expect(result.ok).toBe(false);
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(1);
  });

  it('retries 5xx as well as 429', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(mockResponse('boom', 503))
      .mockResolvedValueOnce(mockResponse('<p>Server recovered.</p>'));
    const result = await fetchAndExtract('https://example.com/flaky', { retryDelaysMs: [1, 1] });
    expect(result.ok).toBe(true);
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(2);
  });

  it('sends a browser-like user-agent', async () => {
    global.fetch = jest.fn().mockResolvedValue(mockResponse('<p>ok</p>'));
    await fetchAndExtract('https://example.com/story');
    const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers['user-agent']).toContain('Mozilla/5.0');
    expect(headers['user-agent']).toContain('Chrome/');
  });
});
