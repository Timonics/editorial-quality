import { isJunkSourceDomain, normalizeSourceLogUrl, recordRunSource } from './source-log';

describe('normalizeSourceLogUrl', () => {
  it('returns the URL untouched when there is nothing to strip', () => {
    expect(normalizeSourceLogUrl('https://news.samsung.com/global/samsung-begins-official-rollout')).toBe(
      'https://news.samsung.com/global/samsung-begins-official-rollout',
    );
  });

  it('strips Bing click-tracking params (the msockid duplicate storm)', () => {
    expect(normalizeSourceLogUrl('https://www.samsung.com/uk/?msockid=33599eb4ac79694e0ee5894dada668ea')).toBe(
      'https://www.samsung.com/uk',
    );
  });

  it('treats two URLs differing only by msockid as the same source', () => {
    const a = normalizeSourceLogUrl('https://www.samsung.com/uk/?msockid=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const b = normalizeSourceLogUrl('https://www.samsung.com/uk/?msockid=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(a).toBe(b);
  });

  it('strips utm_* params but keeps real query state', () => {
    expect(normalizeSourceLogUrl('https://store.example.com/buy?utm_source=bing&sku=42')).toBe(
      'https://store.example.com/buy?sku=42',
    );
  });

  it('drops the hash fragment and a trailing slash', () => {
    expect(normalizeSourceLogUrl('https://example.com/story/#section')).toBe('https://example.com/story');
    expect(normalizeSourceLogUrl('https://example.com/story/')).toBe('https://example.com/story');
  });

  it('lowercases the host but preserves path case', () => {
    expect(normalizeSourceLogUrl('https://EXAMPLE.com/Story')).toBe('https://example.com/Story');
  });

  it('returns null for non-URL garbage', () => {
    expect(normalizeSourceLogUrl('not a url')).toBeNull();
    expect(normalizeSourceLogUrl('ftp://example.com/file')).toBeNull();
  });
});

describe('isJunkSourceDomain', () => {
  it('flags adult domains from the live 2026-10-21 run log', () => {
    expect(isJunkSourceDomain('https://xhamsterlive.com/MommmyYummy')).toBe(true);
    expect(isJunkSourceDomain('https://de.xhamsterlive.com/Hannah-2007')).toBe(true);
    expect(isJunkSourceDomain('https://www.pornhub.com/view_video.php')).toBe(true);
  });

  it('matches subdomains of listed domains', () => {
    expect(isJunkSourceDomain('https://ja.xhamsterlive.com/some-model')).toBe(true);
  });

  it('does not flag legitimate sources', () => {
    expect(isJunkSourceDomain('https://news.samsung.com/global/one-ui-9')).toBe(false);
    expect(isJunkSourceDomain('https://support.microsoft.com/windows')).toBe(false);
  });
});

describe('recordRunSource', () => {
  it('adds the normalized URL to the set', () => {
    const sources = new Set<string>();
    expect(recordRunSource(sources, 'https://www.samsung.com/uk/?msockid=abc')).toBe(true);
    expect(sources.has('https://www.samsung.com/uk')).toBe(true);
  });

  it('collapses tracking-param duplicates into one entry', () => {
    const sources = new Set<string>();
    recordRunSource(sources, 'https://www.samsung.com/uk/?msockid=111');
    recordRunSource(sources, 'https://www.samsung.com/uk/?msockid=222');
    recordRunSource(sources, 'https://www.samsung.com/uk/');
    expect(sources.size).toBe(1);
  });

  it('never adds junk domains to the log', () => {
    const sources = new Set<string>();
    expect(recordRunSource(sources, 'https://xhamsterlive.com/MommmyYummy')).toBe(false);
    expect(sources.size).toBe(0);
  });

  it('skips unparsable URLs', () => {
    const sources = new Set<string>();
    expect(recordRunSource(sources, '::not-a-url::')).toBe(false);
    expect(sources.size).toBe(0);
  });
});
