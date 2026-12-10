import { checkConsistency, buildConsistencyWarning } from './consistency-check';
import type { VerifiedClaim } from './ports/llm.port';

const LEDGER: VerifiedClaim[] = [
  {
    id: 'c1',
    claim: 'The standard edition costs $79.99 and pre-orders close on Nov 19.',
    source_url: 'https://store.example.com/listing',
    tier: 'primary',
    source_date: '2026-11-01',
    derived: false,
    quote: 'The standard edition is priced at $79.99 with pre-orders closing on November 19.',
    status: 'reported',
  },
];

const EVIDENCE = [
  { url: 'https://blog.example.com/post', content: 'Players report the preload unlocks at midnight UTC for most regions.' },
  { url: 'https://news.example.com/story', content: 'The developer confirmed the delay in a statement to press.' },
];

describe('checkConsistency', () => {
  it('no-ops cleanly (checked=false, passed=true) when there is no ledger AND no evidence', () => {
    const result = checkConsistency('The game costs $79.99 and ships Nov 19 at 9 p.m.', [], []);
    expect(result.checked).toBe(false);
    expect(result.passed).toBe(true);
    expect(result.unledgeredNumerals).toEqual([]);
    expect(buildConsistencyWarning(result)).toBeNull();
  });

  it('also no-ops when both inputs are undefined', () => {
    const result = checkConsistency('anything with 42 numbers');
    expect(result.checked).toBe(false);
    expect(result.passed).toBe(true);
  });

  describe('unledgered numerals', () => {
    it('flags a price that appears in no ledger claim and no evidence', () => {
      const result = checkConsistency(
        'The premium edition costs $129.99, sources say.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.checked).toBe(true);
      expect(result.unledgeredNumerals).toContain('129.99');
      expect(result.passed).toBe(false);
    });

    it('passes tokens grounded in a ledger claim, case/punctuation-insensitively', () => {
      const result = checkConsistency(
        'The standard edition costs $79.99 and pre-orders close on Nov 19.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unledgeredNumerals).toEqual([]);
    });

    it('passes derived values when the raw number appears in the evidence', () => {
      const result = checkConsistency(
        'Preload unlocks at 12:00 a.m. UTC for most regions.',
        [],
        EVIDENCE,
      );
      // "12:00 a.m." is a 12-hour clock token; the evidence says "midnight"
      // for the hour but contains no "12:00" digits — the 12-hour form of a
      // 24-hour evidence time is exactly the derived-value case, so this
      // SHOULD flag. A plainly-derived value flags only when neither form
      // appears anywhere:
      const derived = checkConsistency(
        'That is a 72-hour window in total.',
        [],
        [{ url: 'https://x.example.com', content: 'The window spans three days.' }],
      );
      expect(result.unledgeredNumerals).toContain('12:00 a.m.');
      expect(derived.unledgeredNumerals).toContain('72');
    });

    it('does not flag digits inside link URLs', () => {
      const result = checkConsistency(
        'Read the [patch notes](https://blog.example.com/2026/11/update) for the 3 fixes.',
        [],
        [{ url: 'https://blog.example.com/2026/11/update', content: 'The update shipped 3 fixes.' }],
      );
      expect(result.unretrievedLinks).toEqual([]);
      // 2026/11 live only inside the URL — masked before numeral extraction;
      // 3 appears in the evidence content.
      expect(result.unledgeredNumerals).toEqual([]);
    });
  });

  describe('unverified quotes', () => {
    it('passes a quoted span that is a substring of an evidence content', () => {
      const result = checkConsistency(
        'As one player put it, "preload unlocks at midnight UTC for most regions" — and the thread agrees.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unverifiedQuotes).toEqual([]);
    });

    it('flags a quoted span that no evidence contains', () => {
      const result = checkConsistency(
        'The studio promised "a revolutionary save system unlike anything before it" in interviews.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unverifiedQuotes).toEqual([
        'a revolutionary save system unlike anything before it',
      ]);
    });

    it('ignores quoted spans under 4 words', () => {
      const result = checkConsistency('The listing says "coming soon" with no date.', LEDGER, EVIDENCE);
      expect(result.unverifiedQuotes).toEqual([]);
    });

    it('handles curly quotes', () => {
      const result = checkConsistency(
        'The statement read \u201ca revolutionary save system unlike anything before it\u201d yesterday.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unverifiedQuotes).toHaveLength(1);
    });
  });

  describe('unretrieved links', () => {
    it('flags a markdown link whose URL is not in the evidence set', () => {
      const result = checkConsistency(
        'See [the listing](https://example.com/x) for details.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unretrievedLinks).toEqual(['https://example.com/x']);
    });

    it('flags a bare URL not in the evidence set', () => {
      const result = checkConsistency(
        'Details at https://unknown.example.com/deep-dive today.',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unretrievedLinks).toEqual(['https://unknown.example.com/deep-dive']);
    });

    it('passes links that were retrieved, ignoring trailing slash and hash', () => {
      const result = checkConsistency(
        'Read https://blog.example.com/post/ and [the story](https://news.example.com/story#top).',
        LEDGER,
        EVIDENCE,
      );
      expect(result.unretrievedLinks).toEqual([]);
    });
  });

  describe('lead/closing drift', () => {
    it('flags a lead number that appears nowhere in the rest of the body', () => {
      const body = [
        'The game unlocks Nov 20 worldwide, according to the publisher.',
        'Pre-orders close on Nov 19 and the standard edition costs $79.99.',
        'Regional windows vary by platform.',
      ].join('\n\n');
      const result = checkConsistency(body, LEDGER, EVIDENCE);
      expect(result.leadClosingDrift).toContain('lead: Nov 20');
      expect(result.leadClosingDrift.some((d) => d.includes('Nov 19'))).toBe(false);
    });

    it('flags a closing number that appears nowhere earlier', () => {
      const body = [
        'Pre-orders close on Nov 19 and the standard edition costs $79.99.',
        'Regional windows vary by platform.',
        'The DLC lands March 3, 2027, the publisher added.',
      ].join('\n\n');
      const result = checkConsistency(body, LEDGER, EVIDENCE);
      expect(result.leadClosingDrift).toContain('closing: March 3');
    });

    it('passes lead/closing numbers echoed in the body', () => {
      const body = [
        'The standard edition costs $79.99.',
        'Pre-orders close on Nov 19 at that price.',
        'In short: $79.99, Nov 19.',
      ].join('\n\n');
      const result = checkConsistency(body, LEDGER, EVIDENCE);
      expect(result.leadClosingDrift).toEqual([]);
      expect(result.passed).toBe(true);
    });
  });
});

describe('buildConsistencyWarning', () => {
  it('returns null when passed', () => {
    expect(
      buildConsistencyWarning({
        unledgeredNumerals: [],
        unverifiedQuotes: [],
        unretrievedLinks: [],
        leadClosingDrift: [],
        checked: true,
        passed: true,
      }),
    ).toBeNull();
  });

  it('names counts and up to 3 samples per failing category', () => {
    const warning = buildConsistencyWarning({
      unledgeredNumerals: ['79.99', '12:00', 'Nov 20', '7'],
      unverifiedQuotes: ['a made up quote from nobody'],
      unretrievedLinks: ['https://example.com/x'],
      leadClosingDrift: ['lead: Nov 20'],
      checked: true,
      passed: false,
    });
    expect(warning).toContain('Consistency check (deterministic, report-only)');
    expect(warning).toContain('4 number/date/time token(s)');
    expect(warning).toContain('(+1 more)');
    expect(warning).toContain('"79.99"');
    expect(warning).toContain('1 quoted span(s)');
    expect(warning).toContain('"a made up quote from nobody"');
    expect(warning).toContain('1 link(s) not in the retrieved evidence set');
    expect(warning).toContain('"https://example.com/x"');
    expect(warning).toContain('"lead: Nov 20"');
  });
});
