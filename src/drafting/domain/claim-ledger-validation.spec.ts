import type { VerifiedClaim } from './ports/llm.port';
import {
  buildDerivedLedgerEntries,
  isRealDateExportedForTests,
  tierForDomain,
  validateClaimLedger,
  type LedgerValidationContext,
} from './claim-ledger-validation';

const RETRIEVED = new Set(['https://www.pcgamer.com/story', 'https://www.rockstargames.com/VI']);

function claim(overrides: Partial<VerifiedClaim>): VerifiedClaim {
  return {
    id: 'c1',
    claim: 'GTA 6 unlocks at 05:00 UTC on 19 Nov 2026.',
    source_url: 'https://www.pcgamer.com/story',
    tier: 'secondary',
    source_date: '2026-10-01',
    derived: false,
    quote: 'The listing shows a single worldwide timestamp of 05:00 UTC on November 19, 2026, for all regions.',
    status: 'reported',
    ...overrides,
  };
}

function ctx(overrides: Partial<LedgerValidationContext> = {}): LedgerValidationContext {
  return {
    retrievedUrls: RETRIEVED,
    deterministicToolCalls: [],
    ...overrides,
  };
}

describe('tierForDomain', () => {
  it('classes publisher/developer/regulator domains as primary', () => {
    expect(tierForDomain('rockstargames.com')).toBe('primary');
    expect(tierForDomain('www.rockstargames.com')).toBe('primary');
    expect(tierForDomain('news.rockstargames.com')).toBe('primary');
    expect(tierForDomain('playstation.com')).toBe('primary');
    expect(tierForDomain('sec.gov')).toBe('primary');
    expect(tierForDomain('businesswire.com')).toBe('primary');
  });

  it('classes established outlets as secondary', () => {
    expect(tierForDomain('reuters.com')).toBe('secondary');
    expect(tierForDomain('www.pcgamer.com')).toBe('secondary');
    expect(tierForDomain('theverge.com')).toBe('secondary');
  });

  it('classes everything unlisted as aggregator', () => {
    expect(tierForDomain('gtavice.net')).toBe('aggregator');
    expect(tierForDomain('random-seo-tracker.example')).toBe('aggregator');
  });
});

describe('validateClaimLedger', () => {
  it('passes a clean ledger and overrides nothing', () => {
    const result = validateClaimLedger([claim({})], ctx());
    expect(result.valid).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.claims[0].tier).toBe('secondary');
  });

  describe('source_url membership', () => {
    it('flags a non-derived claim whose URL was never retrieved', () => {
      const result = validateClaimLedger([claim({ source_url: 'https://never-seen.example/x' })], ctx());
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.severity === 'high' && f.reason.includes('never retrieved'))).toBe(true);
    });

    it('accepts a retrieved URL', () => {
      const result = validateClaimLedger([claim({})], ctx());
      expect(result.findings).toEqual([]);
    });
  });

  describe('derived claims', () => {
    const toolCalls = [
      { tool: 'convert_time', input: { isoDatetime: '2026-11-19T05:00:00Z', targetZone: 'America/New_York' }, output: '2026-11-19 00:00:00 EST (UTC-5)' },
    ];

    it('accepts a derived claim citing a tool that ran with matching output', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'deterministic:convert_time', derived: true, quote: null, claim: 'The US unlocks at 00:00 on Nov 19.', tier: 'aggregator', status: 'reported' })],
        ctx({ deterministicToolCalls: toolCalls }),
      );
      expect(result.findings.filter((f) => f.severity === 'high')).toEqual([]);
    });

    it('flags a derived claim whose tool was never called', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'deterministic:days_between', derived: true, quote: null })],
        ctx({ deterministicToolCalls: toolCalls }),
      );
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('never called'))).toBe(true);
    });

    it('flags a derived claim whose figures appear in no recorded output', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'deterministic:convert_time', derived: true, quote: null, claim: 'The US unlocks at 23:47 on Nov 18.' })],
        ctx({ deterministicToolCalls: toolCalls }),
      );
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('do not appear'))).toBe(true);
    });

    it('flags a non-derived claim using a deterministic pseudo-URL', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'deterministic:convert_time' })],
        ctx({ deterministicToolCalls: toolCalls }),
      );
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('non-derived claim uses a deterministic'))).toBe(true);
    });

    it('flags a derived claim without the deterministic: prefix', () => {
      const result = validateClaimLedger(
        [claim({ derived: true, quote: null })],
        ctx({ deterministicToolCalls: toolCalls }),
      );
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('must use a "deterministic:<tool>"'))).toBe(true);
    });
  });

  describe('tier override', () => {
    it('downgrades a model "primary" tier on an unlisted domain and reports it', () => {
      const result = validateClaimLedger(
        [claim({ tier: 'primary', source_url: 'https://example.com/story' })],
        ctx({ retrievedUrls: new Set(['https://example.com/story']) }),
      );
      expect(result.claims[0].tier).toBe('aggregator');
      expect(result.findings.some((f) => f.severity === 'low' && f.reason.includes('overridden'))).toBe(true);
      // A low-severity override alone keeps the ledger valid.
      expect(result.valid).toBe(true);
    });

    it('upgrades a listed primary domain the model under-tiered, silently', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'https://www.rockstargames.com/VI', tier: 'secondary' })],
        ctx(),
      );
      expect(result.claims[0].tier).toBe('primary');
      expect(result.findings).toEqual([]);
    });

    it('flags an unparseable source_url', () => {
      const result = validateClaimLedger([claim({ source_url: 'not a url' })], ctx());
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('not a valid URL'))).toBe(true);
    });
  });

  describe('source_date', () => {
    it('accepts null and real YYYY-MM-DD dates', () => {
      expect(validateClaimLedger([claim({ source_date: null })], ctx()).findings).toEqual([]);
      expect(validateClaimLedger([claim({ source_date: '2026-02-28' })], ctx()).findings).toEqual([]);
    });

    it('flags malformed and impossible dates', () => {
      for (const bad of ['10/1/2026', '2026-13-01', '2026-02-30', 'October 1, 2026']) {
        const result = validateClaimLedger([claim({ source_date: bad })], ctx());
        expect(result.valid).toBe(false);
        expect(result.findings.some((f) => f.reason.includes('YYYY-MM-DD'))).toBe(true);
      }
    });
  });

  describe('status vs tier', () => {
    it('flags "confirmed" on a non-primary (post-override) source', () => {
      const result = validateClaimLedger([claim({ status: 'confirmed' })], ctx());
      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.reason.includes('confirmed'))).toBe(true);
    });

    it('accepts "confirmed" on a primary-domain source', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'https://www.rockstargames.com/VI', tier: 'primary', status: 'confirmed' })],
        ctx(),
      );
      expect(result.findings).toEqual([]);
    });
  });

  describe('quote presence', () => {
    it('low-finds a non-derived claim with no quote', () => {
      const result = validateClaimLedger([claim({ quote: null })], ctx());
      expect(result.valid).toBe(true);
      expect(result.findings.some((f) => f.severity === 'low' && f.reason.includes('no source quote'))).toBe(true);
    });

    it('low-finds a derived claim that carries a quote', () => {
      const result = validateClaimLedger(
        [claim({ source_url: 'deterministic:convert_time', derived: true })],
        ctx({ deterministicToolCalls: [{ tool: 'convert_time', input: {}, output: '05:00 UTC' }] }),
      );
      expect(result.findings.some((f) => f.severity === 'low' && f.reason.includes('derived claim carries a source quote'))).toBe(true);
    });
  });
});

describe('buildDerivedLedgerEntries', () => {
  it('writes one entry per recorded call with the actual input/output', () => {
    const entries = buildDerivedLedgerEntries([
      { tool: 'convert_time', input: { isoDatetime: '2026-11-19T05:00:00Z', targetZone: 'Europe/London' }, output: '2026-11-19 05:00:00 GMT' },
      { tool: 'days_between', input: { startDate: '2026-10-02', endDate: '2026-11-19' }, output: '48' },
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: 'd1',
      source_url: 'deterministic:convert_time',
      derived: true,
      quote: null,
      status: 'reported',
      tier: 'aggregator',
      source_date: null,
    });
    expect(entries[0].claim).toContain('2026-11-19T05:00:00Z');
    expect(entries[0].claim).toContain('2026-11-19 05:00:00 GMT');
    expect(entries[1].source_url).toBe('deterministic:days_between');
  });

  it('returns an empty array for no calls', () => {
    expect(buildDerivedLedgerEntries([])).toEqual([]);
  });
});

describe('isRealDate (via exported test hook)', () => {
  it('validates calendar reality', () => {
    expect(isRealDateExportedForTests('2024-02-29')).toBe(true); // leap day
    expect(isRealDateExportedForTests('2023-02-29')).toBe(false); // not a leap year
    expect(isRealDateExportedForTests('2026-04-31')).toBe(false); // April has 30 days
    expect(isRealDateExportedForTests('2026-4-1')).toBe(false); // zero-padding required
  });
});
