import {
  buildSerpLandscape,
  extractCapitalizedNGrams,
  extractPageHeadings,
  MAX_SECONDARY_QUERIES,
  mergeSerpLandscapes,
  normalizeHeadingText,
  normalizeSecondaryQueries,
  SERP_MAX_ENTITIES,
  SERP_MAX_HEADINGS_PER_PAGE,
  SERP_MAX_SUBTOPICS,
} from './serp-landscape';
import type { SerpLandscape } from './serp-landscape';
import type { WebSearchResultItem } from '../../drafting/domain/ports/web-search.port';

describe('normalizeHeadingText', () => {
  it('lowercases, strips punctuation, collapses whitespace', () => {
    expect(normalizeHeadingText('How to Enroll: A Step-by-Step Guide!')).toBe('how to enroll a step by step guide');
    expect(normalizeHeadingText('  Windows   10  ESU ')).toBe('windows 10 esu');
  });

  it('returns null for junk — empty, no letters, or a single short word', () => {
    expect(normalizeHeadingText('')).toBeNull();
    expect(normalizeHeadingText('!!!')).toBeNull();
    expect(normalizeHeadingText('FAQ')).toBeNull();
    expect(normalizeHeadingText('More')).toBeNull();
  });

  it('keeps a single long word (a real product name, not boilerplate)', () => {
    expect(normalizeHeadingText('Eligibility')).toBe('eligibility');
    expect(normalizeHeadingText('Troubleshooting')).toBe('troubleshooting');
  });
});

describe('extractPageHeadings', () => {
  it('extracts h2 and h3 only, in document order, normalized', () => {
    const html = '<h1>Title</h1><h2>How to Enroll</h2><p>x</p><h3>Pricing &amp; Cost</h3><h4>Ignored</h4>';
    expect(extractPageHeadings(html)).toEqual(['how to enroll', 'pricing cost']);
  });

  it('returns an empty array when there are no h2/h3 tags', () => {
    expect(extractPageHeadings('<p>plain text, no headings</p>')).toEqual([]);
  });

  it('caps at SERP_MAX_HEADINGS_PER_PAGE so boilerplate nav cannot flood the list', () => {
    const html = Array.from({ length: SERP_MAX_HEADINGS_PER_PAGE + 10 }, (_, i) => `<h2>Section ${i} unique heading</h2>`).join('');
    expect(extractPageHeadings(html)).toHaveLength(SERP_MAX_HEADINGS_PER_PAGE);
  });
});

describe('extractCapitalizedNGrams', () => {
  it('collects 2- and 3-word capitalized windows, digits allowed', () => {
    const found = extractCapitalizedNGrams('Windows 10 ESU ends in October');
    expect(found).toContain('Windows 10');
    expect(found).toContain('Windows 10 ESU');
    expect(found).toContain('10 ESU');
  });

  it('rejects windows led by title-case stopwords ("The", "How")', () => {
    const found = extractCapitalizedNGrams('The Galaxy S26 Review');
    expect(found).not.toContain('The Galaxy');
    expect(found).toContain('Galaxy S26');
  });

  it('rejects windows containing a lowercase word', () => {
    const found = extractCapitalizedNGrams('Samsung unveiled the Galaxy S26 today');
    expect(found).toContain('Galaxy S26');
    expect(found).not.toContain('the Galaxy');
  });
});

describe('buildSerpLandscape', () => {
  const item = (url: string, title: string, content = 'snippet'): WebSearchResultItem => ({ url, title, content });

  const page = (headings: string[]): string =>
    `<html><body>${headings.map((h) => `<h2>${h}</h2>`).join('')}<p>body text words here</p></body></html>`;

  it('marks unfetched results as snippet fallback with empty headings and zero word count', () => {
    const landscape = buildSerpLandscape('windows 10 esu', [item('https://a.com/x', 'A')], new Map(), '2026-10-09T00:00:00Z');
    expect(landscape.results[0].fetched).toBe(false);
    expect(landscape.results[0].headings).toEqual([]);
    expect(landscape.results[0].wordCount).toBe(0);
    expect(landscape.results[0].snippet).toBe('snippet');
    expect(landscape.subtopics).toEqual([]);
  });

  it('ranks subtopics by distinct-result frequency, not raw repetition', () => {
    const items = [item('https://a.com/1', 'A'), item('https://b.com/2', 'B')];
    // Page A repeats "How to enroll" three times (nav boilerplate) and page B
    // carries it once — consensus count is 2, same as "Eligibility
    // requirements" (once per page). First-seen breaks the tie.
    const fetched = new Map<string, string>([
      ['https://a.com/1', page(['How to Enroll', 'How to Enroll', 'How to Enroll', 'Eligibility Requirements'])],
      ['https://b.com/2', page(['How to Enroll', 'Eligibility Requirements'])],
    ]);
    const landscape = buildSerpLandscape('windows 10 esu', items, fetched, '2026-10-09T00:00:00Z');
    expect(landscape.results[0].fetched).toBe(true);
    expect(landscape.results[0].headings[0]).toBe('how to enroll');
    expect(landscape.results[0].wordCount).toBeGreaterThan(0);
    expect(landscape.subtopics[0]).toBe('how to enroll');
    expect(landscape.subtopics[1]).toBe('eligibility requirements');
  });

  it('excludes the query\'s own normalized form from subtopics', () => {
    const items = [item('https://a.com/1', 'A')];
    const fetched = new Map<string, string>([['https://a.com/1', page(['Windows 10 ESU: Everything You Need', 'How to Enroll'])]]);
    const landscape = buildSerpLandscape('Windows 10 ESU', items, fetched, '2026-10-09T00:00:00Z');
    expect(landscape.subtopics).not.toContain('windows 10 esu');
    expect(landscape.subtopics).toContain('how to enroll');
  });

  it('caps the subtopic list at SERP_MAX_SUBTOPICS', () => {
    const headings = Array.from({ length: SERP_MAX_SUBTOPICS + 5 }, (_, i) => `Unique Subtopic Number ${i}`);
    const items = [item('https://a.com/1', 'A')];
    const fetched = new Map<string, string>([['https://a.com/1', page(headings)]]);
    const landscape = buildSerpLandscape('query', items, fetched, '2026-10-09T00:00:00Z');
    expect(landscape.subtopics).toHaveLength(SERP_MAX_SUBTOPICS);
  });

  it('ranks entities by cross-result frequency over titles and fetched text', () => {
    const items = [
      item('https://a.com/1', 'Windows 10 ESU Guide'),
      item('https://b.com/2', 'Windows 10 ESU Explained'),
      item('https://c.com/3', 'October 2026 Deadline Looms'),
    ];
    const fetched = new Map<string, string>([['https://a.com/1', page(['Overview'])]]);
    const landscape = buildSerpLandscape('windows 10 esu', items, fetched, '2026-10-09T00:00:00Z');
    // "Windows 10" appears in two distinct results' titles; single-result
    // n-grams rank below it.
    expect(landscape.entities[0]).toBe('Windows 10');
    expect(landscape.entities.indexOf('October 2026')).toBeGreaterThan(0);
  });

  it('is deterministic — same inputs produce a deep-equal landscape', () => {
    const items = [item('https://a.com/1', 'A'), item('https://b.com/2', 'B')];
    const fetched = new Map<string, string>([
      ['https://a.com/1', page(['How to Enroll'])],
      ['https://b.com/2', page(['How to Enroll'])],
    ]);
    const a = buildSerpLandscape('q', items, fetched, '2026-10-09T00:00:00Z');
    const b = buildSerpLandscape('q', items, fetched, '2026-10-09T00:00:00Z');
    expect(a).toEqual(b);
  });
});

describe('normalizeSecondaryQueries (Mechanism A2)', () => {
  it('returns [] for undefined / empty input', () => {
    expect(normalizeSecondaryQueries('windows 10 esu', undefined)).toEqual([]);
    expect(normalizeSecondaryQueries('windows 10 esu', [])).toEqual([]);
  });

  it('trims whitespace and preserves the caller\'s first-seen casing', () => {
    expect(normalizeSecondaryQueries('q', ['  windows 10 esu enrollment ', '\twindows 10 end of life\t'])).toEqual([
      'windows 10 esu enrollment',
      'windows 10 end of life',
    ]);
  });

  it('drops empty strings and duplicates case-insensitively', () => {
    expect(normalizeSecondaryQueries('q', ['a query', 'A QUERY', ' ', 'b query'])).toEqual(['a query', 'b query']);
  });

  it('drops the primary query itself (even with different casing/whitespace)', () => {
    expect(normalizeSecondaryQueries('Windows 10 ESU', [' windows 10 esu ', 'windows 10 esu enrollment'])).toEqual([
      'windows 10 esu enrollment',
    ]);
  });

  it('caps at MAX_SECONDARY_QUERIES', () => {
    const raw = Array.from({ length: MAX_SECONDARY_QUERIES + 3 }, (_, i) => `query ${i}`);
    const out = normalizeSecondaryQueries('q', raw);
    expect(out).toHaveLength(MAX_SECONDARY_QUERIES);
    expect(out[0]).toBe('query 0');
  });
});

describe('mergeSerpLandscapes (Mechanism A2)', () => {
  const landscape = (query: string, subtopics: string[], entities: string[]): SerpLandscape => ({
    query,
    fetchedAt: '2026-10-09T00:00:00Z',
    results: [{ url: `https://${query}.com`, title: query, headings: [], wordCount: 0, snippet: 's', fetched: false }],
    subtopics,
    entities,
  });

  it('returns the primary unchanged when there are no secondaries', () => {
    const primary = landscape('q', ['a'], ['X']);
    expect(mergeSerpLandscapes(primary, [])).toBe(primary);
  });

  it('keeps primary order first, then appends secondary-only items in secondary order', () => {
    const primary = landscape('q', ['a', 'b'], ['P']);
    const s1 = landscape('s1', ['b', 'c'], ['Q']);
    const s2 = landscape('s2', ['d', 'a'], ['R']);
    const merged = mergeSerpLandscapes(primary, [s1, s2]);
    expect(merged.subtopics).toEqual(['a', 'b', 'c', 'd']);
    expect(merged.entities).toEqual(['P', 'Q', 'R']);
  });

  it('keeps the primary\'s results, query and fetchedAt (secondaries contribute subtopics/entities only)', () => {
    const primary = landscape('target query', ['a'], ['P']);
    const merged = mergeSerpLandscapes(primary, [landscape('other query', ['z'], ['Z'])]);
    expect(merged.query).toBe('target query');
    expect(merged.results).toBe(primary.results);
  });

  it('re-caps merged lists at the standard limits', () => {
    const primary = landscape('q', Array.from({ length: SERP_MAX_SUBTOPICS }, (_, i) => `p${i}`), []);
    const s1 = landscape('s1', Array.from({ length: SERP_MAX_SUBTOPICS }, (_, i) => `s${i}`), []);
    const merged = mergeSerpLandscapes(primary, [s1]);
    expect(merged.subtopics).toHaveLength(SERP_MAX_SUBTOPICS);
    expect(merged.subtopics[SERP_MAX_SUBTOPICS - 1]).toBe(`p${SERP_MAX_SUBTOPICS - 1}`);
    // Entities cap applies too.
    const ePrimary = landscape('q', [], Array.from({ length: SERP_MAX_ENTITIES + 2 }, (_, i) => `E${i}`));
    const eMerged = mergeSerpLandscapes(ePrimary, [landscape('s', [], ['Zeta'])]);
    expect(eMerged.entities).toHaveLength(SERP_MAX_ENTITIES);
  });
});
