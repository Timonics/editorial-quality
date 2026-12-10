import {
  DETERMINISTIC_TOOL_DEFINITIONS,
  executeDeterministicTool,
  isDeterministicTool,
} from './deterministic-tools';

describe('deterministic-tools', () => {
  describe('isDeterministicTool', () => {
    it('recognizes the three deterministic tools and nothing else', () => {
      expect(isDeterministicTool('convert_time')).toBe(true);
      expect(isDeterministicTool('days_between')).toBe(true);
      expect(isDeterministicTool('calc')).toBe(true);
      expect(isDeterministicTool('web_search')).toBe(false);
      expect(isDeterministicTool('fetch_url')).toBe(false);
      expect(isDeterministicTool('rm -rf /')).toBe(false);
    });
  });

  describe('DETERMINISTIC_TOOL_DEFINITIONS', () => {
    it('defines exactly convert_time, days_between and calc, each with a JSON-Schema inputSchema', () => {
      expect(DETERMINISTIC_TOOL_DEFINITIONS.map((d) => d.name)).toEqual(['convert_time', 'days_between', 'calc']);
      for (const def of DETERMINISTIC_TOOL_DEFINITIONS) {
        expect(def.description.length).toBeGreaterThan(0);
        expect(def.inputSchema.type).toBe('object');
      }
    });

    it('convert_time description demands IANA names and forbids self-computed arithmetic', () => {
      const def = DETERMINISTIC_TOOL_DEFINITIONS.find((d) => d.name === 'convert_time');
      expect(def?.description).toContain('IANA');
      expect(def?.description).toMatch(/do NOT do this arithmetic yourself/i);
    });
  });

  describe('convert_time', () => {
    // These are the exact real-world values a real draft got wrong: US DST
    // ended Nov 1 2026, UK DST ended Oct 25 2026 — so 05:00 UTC on Nov 19
    // is midnight EST in New York and 5:00 AM GMT in London.
    it('converts 2026-11-19T05:00:00Z to midnight EST (US DST already ended)', () => {
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['America/New_York'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.result).toContain('America/New_York:');
        expect(result.result).toContain('Nov 19, 2026');
        expect(result.result).toContain('12:00:00 AM');
        expect(result.result).toContain('EST');
      }
    });

    it('converts the same instant to 5:00 AM GMT in London (UK DST already ended)', () => {
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['Europe/London'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.result).toContain('Nov 19, 2026');
        expect(result.result).toContain('5:00:00 AM');
        expect(result.result).toContain('GMT');
      }
    });

    it('converts across the US DST boundary correctly (summer EDT, not EST)', () => {
      // 2026-07-01T05:00:00Z — US DST is active, so New York is EDT (UTC-4): 1:00 AM.
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-07-01T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['America/New_York'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.result).toContain('Jul 1, 2026');
        expect(result.result).toContain('1:00:00 AM');
        expect(result.result).toContain('EDT');
      }
    });

    it('maps to multiple zones in one call', () => {
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['America/New_York', 'America/Los_Angeles'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const lines = result.result.split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('America/New_York');
        expect(lines[1]).toContain('America/Los_Angeles');
        expect(lines[1]).toContain('9:00:00 PM'); // 05:00 UTC = 9 PM PST the prior evening
      }
    });

    // Round-2 external review (2026-10): convert_time must accept whatever
    // target-zone shape the model emits — the documented array form, a
    // single string, or the targetZone/targetZones aliases — so batching
    // several zones into one call never fails on parameter-shape drift.
    it('accepts a single target zone as a plain string (batch back-compat)', () => {
      const single = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: 'America/New_York',
      });
      const array = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['America/New_York'],
      });
      expect(single).toEqual(array);
    });

    it('accepts the targetZone (string) and targetZones (array) aliases', () => {
      const viaTargetZone = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        targetZone: 'America/New_York',
      });
      const viaTargetZones = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        targetZones: ['America/New_York', 'Europe/London'],
      });
      expect(viaTargetZone.ok).toBe(true);
      expect(viaTargetZones.ok).toBe(true);
      if (viaTargetZones.ok) {
        expect(viaTargetZones.result.split('\n')).toHaveLength(2);
      }
    });

    it('prefers toTimezone over the aliases when both are present', () => {
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['Europe/London'],
        targetZones: ['America/New_York'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.result).toContain('Europe/London');
    });

    it('still rejects a missing target zone across all accepted parameter names', () => {
      for (const input of [
        { isoTimestamp: '2026-11-19T05:00:00Z', fromTimezone: 'UTC' },
        { isoTimestamp: '2026-11-19T05:00:00Z', fromTimezone: 'UTC', toTimezone: [] },
      ]) {
        const result = executeDeterministicTool('convert_time', input);
        expect(result.ok).toBe(false);
      }
    });

    it('treats a naive "YYYY-MM-DD HH:mm" timestamp as UTC', () => {
      const naive = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19 05:00',
        fromTimezone: 'UTC',
        toTimezone: ['Europe/London'],
      });
      const explicit = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['Europe/London'],
      });
      expect(naive).toEqual(explicit);
    });

    it('rejects non-IANA names like "Eastern" with a helpful error', () => {
      const result = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'UTC',
        toTimezone: ['Eastern'],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('IANA');
    });

    it('rejects an invalid fromTimezone and unparseable timestamps', () => {
      const badZone = executeDeterministicTool('convert_time', {
        isoTimestamp: '2026-11-19T05:00:00Z',
        fromTimezone: 'Not/AZone',
        toTimezone: ['UTC'],
      });
      expect(badZone.ok).toBe(false);

      const badDate = executeDeterministicTool('convert_time', {
        isoTimestamp: 'not a date',
        fromTimezone: 'UTC',
        toTimezone: ['UTC'],
      });
      expect(badDate.ok).toBe(false);
    });
  });

  describe('days_between', () => {
    it('computes a same-month difference', () => {
      const result = executeDeterministicTool('days_between', { startDate: '2026-10-02', endDate: '2026-10-09' });
      expect(result).toEqual({ ok: true, result: '7 days' });
    });

    it('computes across a month boundary', () => {
      const result = executeDeterministicTool('days_between', { startDate: '2026-10-15', endDate: '2026-11-15' });
      expect(result).toEqual({ ok: true, result: '31 days' });
    });

    it('computes across a year boundary (leap-year span)', () => {
      const result = executeDeterministicTool('days_between', { startDate: '2023-12-31', endDate: '2025-01-01' });
      expect(result).toEqual({ ok: true, result: '367 days' }); // 2024 is a leap year (366d) + 1
    });

    it('counts backwards as negative and accepts ISO input', () => {
      const result = executeDeterministicTool('days_between', {
        startDate: '2026-11-19T12:00:00Z',
        endDate: '2026-11-01T00:00:00Z',
      });
      expect(result).toEqual({ ok: true, result: '-18 days' });
    });

    it('rejects unparseable dates', () => {
      const result = executeDeterministicTool('days_between', { startDate: 'banana', endDate: '2026-11-19' });
      expect(result.ok).toBe(false);
    });
  });

  describe('calc', () => {
    it('respects operator precedence', () => {
      expect(executeDeterministicTool('calc', { expression: '2 + 3 * 4' })).toEqual({ ok: true, result: '14' });
    });

    it('evaluates parentheses', () => {
      expect(executeDeterministicTool('calc', { expression: '(2 + 3) * 4' })).toEqual({ ok: true, result: '20' });
    });

    it('handles decimals, division and modulo', () => {
      expect(executeDeterministicTool('calc', { expression: '79.99 * 1.08' })).toEqual({ ok: true, result: '86.3892' });
      expect(executeDeterministicTool('calc', { expression: '10 / 4' })).toEqual({ ok: true, result: '2.5' });
      expect(executeDeterministicTool('calc', { expression: '10 % 3' })).toEqual({ ok: true, result: '1' });
    });

    it('handles unary minus and float noise', () => {
      expect(executeDeterministicTool('calc', { expression: '-3 + 5' })).toEqual({ ok: true, result: '2' });
      expect(executeDeterministicTool('calc', { expression: '0.1 + 0.2' })).toEqual({ ok: true, result: '0.3' });
      expect(executeDeterministicTool('calc', { expression: '3 - -2' })).toEqual({ ok: true, result: '5' });
    });

    it('rejects injection-ish input without evaluating anything', () => {
      for (const expression of ['1; alert(1)', 'process.exit()', '1 + abc', '2 ** 10', 'console.log(1)', '1,2']) {
        const result = executeDeterministicTool('calc', { expression });
        expect(result.ok).toBe(false);
      }
    });

    it('rejects malformed expressions (unbalanced parens, trailing operator, double operator)', () => {
      expect(executeDeterministicTool('calc', { expression: '(2 + 3' }).ok).toBe(false);
      expect(executeDeterministicTool('calc', { expression: '2 +' }).ok).toBe(false);
      expect(executeDeterministicTool('calc', { expression: '2 * * 3' }).ok).toBe(false);
      expect(executeDeterministicTool('calc', { expression: '1 / 0' }).ok).toBe(false);
    });
  });

  describe('executeDeterministicTool dispatch', () => {
    it('errors on unknown tool names', () => {
      const result = executeDeterministicTool('web_search', { query: 'x' });
      expect(result).toEqual({ ok: false, error: 'Unknown deterministic tool: web_search' });
    });
  });
});
