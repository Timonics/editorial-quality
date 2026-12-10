import {
  computeSeoMetrics,
  containsTerm,
  findMissingSubtopics,
  partitionSecondaryKeywords,
  queryContentTerms,
  extractDraftHeadings,
  SEO_COVERAGE_FLOOR,
} from './seo-metrics';
import type { ScorableArticle, SeoScoringContext } from './ports/scoring.port';
import type { SerpLandscape } from '../../seo/domain/serp-landscape';

const QUERY = 'windows 10 esu signup';

function article(overrides: Partial<ScorableArticle> = {}): ScorableArticle {
  return {
    title: 'Windows 10 ESU Signup Guide',
    excerpt: 'e',
    body: [
      'Microsoft extended Windows 10 ESU signup for consumers in 2026.',
      'The program lets home users keep security updates flowing after support ends.',
      '## How the Windows 10 ESU Signup Works',
      'Enrollment runs through the Windows Update settings page and costs nothing for the first year.',
      'Eligibility requirements are modest: any activated Windows 10 PC qualifies, including machines several versions behind.',
      '## How to Enroll',
      'Open Settings, choose Windows Update, and select the extended security option before the October 2026 deadline.',
      'Microsoft says the consumer enrollment is separate from the commercial ESU channel, which IT departments have used since 2025.',
      'Consumer machines enrolled in the program receive monthly security updates with no change to daily use.',
      'The company has not said how long the consumer window stays open, only that the October 2026 cutoff is final.',
      'Support agents say the most common enrollment problem is a Microsoft account that still shows an old device name, which the settings page lets users correct in place.',
      'Users who miss the cutoff can still upgrade to Windows 11 for free on compatible hardware, though Microsoft acknowledges millions of older PCs fail the compatibility check.',
    ].join('\n\n'),
    metadata: { metaDescription: 'm', tags: [] },
    sources: [],
    searchEvidence: [],
    ...overrides,
  };
}

function landscape(subtopics: string[]): SerpLandscape {
  return {
    query: QUERY,
    fetchedAt: '2026-10-09T00:00:00Z',
    results: [],
    subtopics,
    entities: [],
  };
}

function ctx(overrides: Partial<SeoScoringContext> = {}): SeoScoringContext {
  return { targetQuery: QUERY, serpLandscape: landscape(['how to enroll', 'eligibility requirements']), ...overrides };
}

function metricNames(metrics: ReturnType<typeof computeSeoMetrics>): string[] {
  return metrics.map((m) => m.name);
}

describe('queryContentTerms', () => {
  it('drops stopwords, short tokens, and duplicates, keeping order', () => {
    expect(queryContentTerms('what is the windows 10 esu program for pcs')).toEqual(['windows', '10', 'esu', 'program', 'pcs']);
  });

  it('keeps load-bearing comparison words like "vs"', () => {
    expect(queryContentTerms('pixel 9 vs galaxy s26')).toEqual(['pixel', '9', 'vs', 'galaxy', 's26']);
  });
});

describe('containsTerm', () => {
  it('requires word boundaries on both sides', () => {
    expect(containsTerm('the windows 10 deadline', 'windows 10')).toBe(true);
    expect(containsTerm('windows 105 updates', 'windows 10')).toBe(false);
    expect(containsTerm('reuSignups are open', 'signup')).toBe(false);
  });

  it('tolerates punctuation between phrase words', () => {
    expect(containsTerm("windows 10's esu", 'windows 10')).toBe(true);
  });
});

describe('extractDraftHeadings', () => {
  it('extracts markdown H2/H3 normalized the same way as SERP headings', () => {
    expect(extractDraftHeadings('## How to Enroll\n\ntext\n\n### Pricing & Cost\n\nmore')).toEqual([
      'how to enroll',
      'pricing cost',
    ]);
    expect(extractDraftHeadings('# H1 ignored\ntext')).toEqual([]);
  });
});

describe('computeSeoMetrics', () => {
  it('returns [] when there is no SEO context (existing callers untouched)', () => {
    expect(computeSeoMetrics(article(), null)).toEqual([]);
  });

  it('scores a well-targeted draft at 100 across query metrics and coverage', () => {
    const metrics = computeSeoMetrics(article(), ctx());
    const byName = Object.fromEntries(metrics.map((m) => [m.name, m]));
    expect(byName.query_in_title.normalizedScore).toBe(100);
    expect(byName.query_in_lead.normalizedScore).toBe(100);
    expect(byName.query_heading_coverage.normalizedScore).toBe(100);
    expect(byName.serp_subtopic_coverage.normalizedScore).toBe(100);
    expect(byName.query_density.normalizedScore).toBe(100);
    expect(metrics.every((m) => m.category === 'SEO')).toBe(true);
  });

  it('flags a draft whose title and lead ignore the query', () => {
    const metrics = computeSeoMetrics(
      article({
        title: 'The October Deadline Is Closer Than You Think',
        body: 'Support ends soon for millions of machines. The deadline matters more than most people realize.\n\n## Why Timing Matters\n\nAct before October.',
      }),
      ctx(),
    );
    const byName = Object.fromEntries(metrics.map((m) => [m.name, m]));
    expect(byName.query_in_title.normalizedScore).toBe(0);
    expect(byName.query_in_lead.normalizedScore).toBe(0);
  });

  it('counts partial SERP subtopic coverage as a fraction', () => {
    // "how to enroll" covered (in a heading), "eligibility requirements" not.
    const metrics = computeSeoMetrics(
      article({
        body: 'Microsoft extended Windows 10 ESU signup for consumers in 2026.\n\n## How to Enroll\n\nOpen Settings and enroll before the deadline.',
      }),
      ctx(),
    );
    const coverage = metrics.find((m) => m.name === 'serp_subtopic_coverage')!;
    expect(coverage.rawValue).toBeCloseTo(0.5, 10);
    expect(coverage.normalizedScore).toBe(50);
  });

  it('omits serp_subtopic_coverage when the landscape is null — "no evidence" stays distinguishable from "covered nothing"', () => {
    const metrics = computeSeoMetrics(article(), ctx({ serpLandscape: null }));
    expect(metricNames(metrics)).not.toContain('serp_subtopic_coverage');
    // Query metrics still compute against the target query alone.
    expect(metricNames(metrics)).toEqual(
      expect.arrayContaining(['query_in_title', 'query_in_lead', 'query_heading_coverage', 'query_density']),
    );
  });

  it('scores query_density down for under-use and for stuffing', () => {
    const filler = 'The program details are documented by Microsoft for consumer devices. ';
    const under = article({ body: filler.repeat(20) }); // 0 occurrences — never states the query
    const underDensity = computeSeoMetrics(under, ctx()).find((m) => m.name === 'query_density')!;
    expect(underDensity.rawValue).toBe(0);
    expect(underDensity.normalizedScore).toBe(0);

    const stuffed = article({ body: 'Windows 10 ESU signup! '.repeat(25) }); // ~100 words, ~25 occurrences
    const stuffedDensity = computeSeoMetrics(stuffed, ctx()).find((m) => m.name === 'query_density')!;
    expect(stuffedDensity.rawValue).toBeGreaterThanOrEqual(20);
    expect(stuffedDensity.normalizedScore).toBe(0);
  });

  it('omits secondary_keyword_coverage when the job carries no secondaries (single-keyword jobs unchanged)', () => {
    const metrics = computeSeoMetrics(article(), ctx());
    expect(metricNames(metrics)).not.toContain('secondary_keyword_coverage');
  });

  it('emits secondary_keyword_coverage as a fraction of secondaries whose terms all appear in the body (A2)', () => {
    const body = [
      'Microsoft extended Windows 10 ESU signup for consumers in 2026.',
      'Enrollment is the consumer path; commercial IT departments use a separate licensing channel.',
      'After support ends in October 2026, enrolled machines keep receiving monthly security updates.',
    ].join('\n\n');
    const metrics = computeSeoMetrics(
      article({ body }),
      ctx({ secondaryQueries: ['windows 10 esu enrollment', 'windows 10 end of life'] }),
    );
    const coverage = metrics.find((m) => m.name === 'secondary_keyword_coverage')!;
    // "windows 10 esu enrollment": all terms present (incl. "Enrollment" in para 2).
    // "windows 10 end of life": body says "ends"/"support", never "end" + "life" → missing.
    expect(coverage.rawValue).toBeCloseTo(0.5, 10);
    expect(coverage.normalizedScore).toBe(50);
  });

  it('scores secondary_keyword_coverage at 100 when every secondary is present and names none missing (A2)', () => {
    const body = [
      'Microsoft extended Windows 10 ESU signup for consumers in 2026.',
      '## Enrollment and End of Life',
      'The consumer enrollment runs through Windows Update settings, and the program exists because Windows 10 reaches end of life in October 2026.',
    ].join('\n\n');
    const secondaryQueries = ['windows 10 esu enrollment', 'windows 10 end of life'];
    const { covered, missing } = partitionSecondaryKeywords(body, secondaryQueries);
    expect(missing).toEqual([]);
    expect(covered).toEqual(secondaryQueries);
    const metrics = computeSeoMetrics(article({ body }), ctx({ secondaryQueries }));
    expect(metrics.find((m) => m.name === 'secondary_keyword_coverage')!.normalizedScore).toBe(100);
  });

  it('generalizes query_heading_coverage to the union of all keywords\' content terms (A2)', () => {
    // Headings cover the primary terms (windows, 10, esu) but never mention "life".
    const body = '## Windows 10 ESU Signup and Enrollment\n\nMicrosoft extended the program for consumers.';
    const metrics = computeSeoMetrics(
      article({ body }),
      ctx({ secondaryQueries: ['windows 10 end of life'] }),
    );
    const headingCoverage = metrics.find((m) => m.name === 'query_heading_coverage')!;
    // Union terms: windows, 10, esu, signup (primary) + end, life (secondary) = 6; covered = 4.
    expect(headingCoverage.rawValue).toBeCloseTo(4 / 6, 10);
  });
});

describe('findMissingSubtopics', () => {
  it('names exactly the subtopics absent from headings and body', () => {
    const missing = findMissingSubtopics(
      '## How to Enroll\n\nOpen Settings and enroll.',
      ['how to enroll', 'eligibility requirements', 'pricing and cost'],
    );
    expect(missing).toEqual(['eligibility requirements', 'pricing and cost']);
  });

  it('returns [] for an empty landscape', () => {
    expect(findMissingSubtopics('any body', [])).toEqual([]);
  });
});

describe('partitionSecondaryKeywords (Mechanism A2)', () => {
  it('a bare numeral in unrelated prose does NOT satisfy a digit content term (Sentinel review)', () => {
    // "only 15 minutes" contains '15' but nowhere near "iphone" — the
    // secondary must stay missing so the rewrite loop names the gap.
    const { covered, missing } = partitionSecondaryKeywords(
      'The iPhone line remains popular. Setup takes only 15 minutes out of the box.',
      ['iphone 15'],
    );
    expect(covered).toEqual([]);
    expect(missing).toEqual(['iphone 15']);
  });

  it('the digit adjacent to its alphabetic co-term counts as covered', () => {
    const { covered, missing } = partitionSecondaryKeywords(
      'Apple announced the iPhone 15 in September, and pre-orders opened the same week.',
      ['iphone 15'],
    );
    expect(covered).toEqual(['iphone 15']);
    expect(missing).toEqual([]);
  });

  it('digit near the co-term in EITHER order counts, across punctuation', () => {
    const { covered } = partitionSecondaryKeywords(
      'The upgrade path is simple: 11. Windows PCs are supported via the installation assistant.',
      ['windows 11'],
    );
    expect(covered).toEqual(['windows 11']);
  });

  it('a secondary with no alphabetic terms cannot be covered by a lone numeral', () => {
    const { covered, missing } = partitionSecondaryKeywords('The year 2026 brought many changes.', ['2026']);
    expect(covered).toEqual([]);
    expect(missing).toEqual(['2026']);
  });

  it('multi-term secondaries still require every non-digit term present', () => {
    const { covered, missing } = partitionSecondaryKeywords(
      'Google shipped the Pixel 9 in October and the Pixel 10 a year later.',
      ['pixel 9 pro'],
    );
    expect(covered).toEqual([]);
    expect(missing).toEqual(['pixel 9 pro']);
  });
});

describe('SEO_COVERAGE_FLOOR', () => {
  it('is the documented 60-point completeness bar the revise loop keys on', () => {
    expect(SEO_COVERAGE_FLOOR).toBe(60);
  });
});
