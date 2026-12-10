import {
  buildGroundingWarning,
  checkCitations,
  checkEvidenceGrounding,
  extractCitedUrls,
  findUnsupportedNumbers,
  normalizeUrlForComparison,
} from './evidence-grounding';

describe('normalizeUrlForComparison', () => {
  it('treats http and https as the same page', () => {
    expect(normalizeUrlForComparison('http://example.com/a')).toBe(normalizeUrlForComparison('https://example.com/a'));
  });

  it('strips leading www. and lowercases the host', () => {
    expect(normalizeUrlForComparison('https://WWW.Example.COM/A')).toBe('example.com/A');
  });

  it('strips tracking params and utm_* but keeps substantive query params', () => {
    const norm = normalizeUrlForComparison('https://example.com/a?utm_source=x&page=2&utm_medium=y');
    expect(norm).toBe('example.com/a?page=2');
  });

  it('sorts remaining query params so order does not matter', () => {
    const a = normalizeUrlForComparison('https://example.com/a?b=2&a=1');
    const b = normalizeUrlForComparison('https://example.com/a?a=1&b=2');
    expect(a).toBe(b);
  });

  it('strips hash, default port, trailing slash, and index.html', () => {
    expect(normalizeUrlForComparison('https://example.com:443/a/index.html#section')).toBe('example.com/a');
    expect(normalizeUrlForComparison('https://example.com/')).toBe('example.com');
  });

  it('keeps a non-default port', () => {
    expect(normalizeUrlForComparison('https://example.com:8080/a')).toBe('example.com:8080/a');
  });
});

describe('extractCitedUrls', () => {
  it('extracts markdown link hrefs and bare URLs, deduped', () => {
    const body =
      'See [the study](https://example.com/study) and https://example.com/other ' +
      'plus [the study again](https://example.com/study).';
    expect(extractCitedUrls(body)).toEqual(['https://example.com/study', 'https://example.com/other']);
  });

  it('stops bare URLs at sentence punctuation', () => {
    expect(extractCitedUrls('Visit https://example.com/page. Then more text.')).toEqual([
      'https://example.com/page',
    ]);
  });

  it('ignores non-http schemes and images with no link', () => {
    const body = '![alt](https://example.com/img.png) and [mail](mailto:a@b.com)';
    expect(extractCitedUrls(body)).toEqual([]);
  });
});

describe('checkCitations', () => {
  const evidence = [
    { url: 'https://www.example.com/news/article', content: 'snippet' },
    { url: 'https://other.com/page?utm_source=x', content: 'snippet' },
  ];

  it('passes when every cited URL was retrieved (modulo normalization)', () => {
    const body =
      '[a](https://example.com/news/article) [b](http://other.com/page?utm_medium=y) [c](https://example.com/news/)';
    const result = checkCitations(body, evidence);
    expect(result.passed).toBe(true);
    expect(result.unverifiedUrls).toEqual([]);
    expect(result.citedUrls).toHaveLength(3);
  });

  it('flags a cited URL carrying substantive query params the retrieved URL did not have', () => {
    const body = '[b](http://other.com/page?utm_medium=y&page=99)';
    const result = checkCitations(body, evidence);
    expect(result.passed).toBe(false);
    expect(result.unverifiedUrls).toHaveLength(1);
  });

  it('flags a fabricated deep URL that was never retrieved — the T04 failure class', () => {
    const body = '[release](https://www.businesswire.com/news/home/20260624896565/en/Fake-ID-Here)';
    const retrieved = [
      { url: 'https://www.businesswire.com/news/home/20260624539426/en/Real-Release', content: 'snippet' },
    ];
    const result = checkCitations(body, retrieved);
    expect(result.passed).toBe(false);
    expect(result.unverifiedUrls).toEqual([
      'https://www.businesswire.com/news/home/20260624896565/en/Fake-ID-Here',
    ]);
  });

  it('allows citing an ancestor of a retrieved URL but not a more specific one', () => {
    const retrieved = [{ url: 'https://example.com/news/article', content: 'snippet' }];
    expect(checkCitations('[ok](https://example.com/news)', retrieved).passed).toBe(true);
    const deeper = checkCitations('[not ok](https://example.com/news/article/section/2)', retrieved);
    expect(deeper.passed).toBe(false);
    expect(deeper.unverifiedUrls).toHaveLength(1);
  });

  it('passes trivially when nothing is cited, even with no evidence', () => {
    expect(checkCitations('plain body, no links', []).passed).toBe(true);
  });
});

describe('findUnsupportedNumbers', () => {
  const evidence = [
    { url: 'https://example.com/study', content: 'The trial tracked 267 participants over 14 months.' },
  ];

  it('flags numbers that appear in no evidence snippet', () => {
    const body = 'The trial tracked 267 participants and cost $4.2 million.';
    expect(findUnsupportedNumbers(body, evidence)).toEqual(['4.2']);
  });

  it('accepts numbers present in evidence, ignoring thousands separators', () => {
    const body = 'Some 1,000 people joined the 267 participants.';
    const withComma = [{ url: 'u', content: 'Some 1000 people joined.' }];
    expect(findUnsupportedNumbers(body, withComma)).toEqual(['267']);
  });

  it('skips single-digit numbers (too ubiquitous to be signal)', () => {
    const body = 'It unlocks at 9 p.m. in 3 time zones.';
    expect(findUnsupportedNumbers(body, evidence)).toEqual([]);
  });

  it('dedupes repeated numbers and caps the report', () => {
    const body = Array.from({ length: 25 }, (_, i) => `stat ${100 + i}`).join(' ');
    const unsupported = findUnsupportedNumbers(body, evidence);
    expect(unsupported).toHaveLength(15);
  });

  it('passes trivially when there is no evidence at all', () => {
    expect(findUnsupportedNumbers('99 red balloons 42', [])).toEqual([]);
  });
});

describe('checkEvidenceGrounding + buildGroundingWarning', () => {
  it('returns null warning when both checks pass', () => {
    const evidence = [{ url: 'https://example.com/a', content: 'mentions 267 cases' }];
    const result = checkEvidenceGrounding('[x](https://example.com/a) saw 267 cases', evidence);
    expect(result.citations.passed).toBe(true);
    expect(result.numbers.passed).toBe(true);
    expect(buildGroundingWarning(result)).toBeNull();
  });

  it('renders a combined report-only warning naming unverified URLs and numbers', () => {
    const evidence = [{ url: 'https://example.com/a', content: 'unrelated snippet' }];
    const body = '[x](https://fabricated.com/deep/link) saw 999 participants and 888 observers.';
    const warning = buildGroundingWarning(checkEvidenceGrounding(body, evidence));
    expect(warning).toContain('Grounding check (deterministic, report-only)');
    expect(warning).toContain('not found in retrieved research');
    expect(warning).toContain('https://fabricated.com/deep/link');
    expect(warning).toContain('999');
    expect(warning).toContain('888');
  });

  it('truncates long unverified-URL and number lists with a +N more note', () => {
    // Evidence exists (so the numbers check runs) but contains neither the
    // cited URLs nor the numbers — everything is unsupported.
    const evidence = [{ url: 'https://real.com/a', content: 'an unrelated snippet' }];
    const body =
      Array.from({ length: 5 }, (_, i) => `[l${i}](https://fake${i}.com/x)`).join(' ') +
      ' ' +
      Array.from({ length: 9 }, (_, i) => `n${1000 + i}`).join(' ');
    const result = checkEvidenceGrounding(body, evidence);
    const warning = buildGroundingWarning(result)!;
    expect(warning).toContain('(+2 more)');
    expect(warning).toContain('(+3 more)');
  });
});
