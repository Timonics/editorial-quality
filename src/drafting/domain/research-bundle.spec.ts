import { fingerprintResearchRequest, researchCacheTtlHours } from './research-bundle';
import type { DraftArticleRequest } from './ports/llm.port';

function request(overrides: Partial<DraftArticleRequest> = {}): DraftArticleRequest {
  return {
    writerSlug: 'alex-rivera',
    site: 'pilot.example',
    topic: 'What time does GTA 6 unlock in the US?',
    persona: 'persona text',
    guidelines: 'guidelines text',
    verifiedFacts: ['fact-a', 'fact-b'],
    requiredSources: ['https://a.example', 'https://b.example'],
    ...overrides,
  } as DraftArticleRequest;
}

describe('fingerprintResearchRequest', () => {
  it('is stable for the same request regardless of array order and object key order', () => {
    const a = fingerprintResearchRequest(request());
    const b = fingerprintResearchRequest(
      request({
        // Same facts/sources in a different order must hash identically.
        verifiedFacts: ['fact-b', 'fact-a'],
        requiredSources: ['https://b.example', 'https://a.example'],
      }),
    );
    expect(b).toBe(a);
  });

  it('changes when the topic changes', () => {
    expect(fingerprintResearchRequest(request({ topic: 'other topic' }))).not.toBe(fingerprintResearchRequest(request()));
  });

  it('changes when the site changes', () => {
    expect(fingerprintResearchRequest(request({ site: 'other.com' }))).not.toBe(fingerprintResearchRequest(request()));
  });

  it('changes when a verified fact is added', () => {
    const withExtra = fingerprintResearchRequest(request({ verifiedFacts: ['fact-a', 'fact-b', 'fact-c'] }));
    expect(withExtra).not.toBe(fingerprintResearchRequest(request()));
  });

  it('changes when a required source is added', () => {
    const withExtra = fingerprintResearchRequest(request({ requiredSources: ['https://a.example', 'https://b.example', 'https://c.example'] }));
    expect(withExtra).not.toBe(fingerprintResearchRequest(request()));
  });

  it('ignores volatile framing fields (asOfDate, insights) and the writer persona', () => {
    const a = fingerprintResearchRequest(request());
    const b = fingerprintResearchRequest(request({ persona: 'a completely different persona', guidelines: 'different guidelines' } as Partial<DraftArticleRequest>));
    expect(b).toBe(a);
  });

  it('treats missing verifiedFacts/requiredSources as empty arrays', () => {
    const bare = fingerprintResearchRequest(request({ verifiedFacts: undefined, requiredSources: undefined }));
    const empty = fingerprintResearchRequest(request({ verifiedFacts: [], requiredSources: [] }));
    expect(bare).toBe(empty);
  });
});

describe('researchCacheTtlHours', () => {
  const KEY = 'EQ_DRAFT_RESEARCH_CACHE_TTL_HOURS';
  const original = process.env[KEY];

  afterEach(() => {
    if (original === undefined) delete process.env[KEY];
    else process.env[KEY] = original;
  });

  it('defaults to 24 when the env var is absent', () => {
    delete process.env[KEY];
    expect(researchCacheTtlHours()).toBe(24);
  });

  it('honors a positive integer override', () => {
    process.env[KEY] = '6';
    expect(researchCacheTtlHours()).toBe(6);
  });

  it('falls back to 24 for zero, negative, and non-numeric values', () => {
    for (const bad of ['0', '-3', 'abc']) {
      process.env[KEY] = bad;
      expect(researchCacheTtlHours()).toBe(24);
    }
  });
});
