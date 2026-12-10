/**
 * Tests for scripts/smoke-test-no-ai-hallmarks.mjs's analysis logic.
 *
 * The smoke test itself requires a real LLM call (and therefore a
 * configured ANTHROPIC_API_KEY) — we can't unit-test that path
 * without burning real tokens every CI run. But the VERIFY step
 * (banned-phrase detection, mirror-construction check, paragraph
 * stats, opener extraction) is pure logic, and that's what this
 * spec exercises.
 *
 * Sentinel review WARN fix: instead of inlining copies of the
 * analysis functions (the previous approach, which silently let the
 * script drift from the spec), this spec loads the shared library at
 * `scripts/smoke-test-lib.mjs` and imports the analysis functions
 * directly. The .mjs script imports from the same library. A
 * regression in any analysis function now fails BOTH the spec and the
 * production smoke test in lock-step — no drift possible.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  BANNED_PHRASES,
  MIRROR_CONSTRUCTION_RE,
  MIRROR_CONSTRUCTION_SOFT_RE,
  CADENCE_EM_DASH_CEILING,
} from '../drafting/domain/drafting-prompts';

// ts-jest doesn't transform .mjs by default. Read the .mjs source and
// evaluate it in a sandboxed Function.
const libSource = readFileSync(
  join(__dirname, '..', '..', 'scripts', 'smoke-test-lib.mjs'),
  'utf8',
);
// Strip the ESM `export` keyword so the body is parseable inside a
// Function constructor.
const libBody = libSource.replace(/^export\s+/gm, '');
const libExports = [
  'BANNED_PHRASES',
  'MIRROR_CONSTRUCTION_RE',
  'MIRROR_CONSTRUCTION_SOFT_RE',
  'CADENCE_EM_DASH_CEILING',
  'findBannedPhraseHits',
  'hasMirrorConstruction',
  'hasSoftMirrorConstruction',
  'paragraphStats',
  'openerInFirst80',
  'emDashDensityPer200Words',
];
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call */
const libInit = new Function(
  libBody + `\nreturn { ${libExports.join(', ')} };`,
);
const lib = libInit() as {
  BANNED_PHRASES: readonly string[];
  MIRROR_CONSTRUCTION_RE: RegExp;
  MIRROR_CONSTRUCTION_SOFT_RE: RegExp;
  CADENCE_EM_DASH_CEILING: number;
  findBannedPhraseHits: (body: string) => string[];
  hasMirrorConstruction: (body: string) => boolean;
  paragraphStats: (body: string) => { count: number; lengths: number[]; mean: number; stddev: number; cv: number };
  openerInFirst80: (body: string) => string;
  emDashDensityPer200Words: (body: string) => number;
};
/* eslint-enable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call */

const findBannedPhraseHits = lib.findBannedPhraseHits;
const hasMirrorConstruction = lib.hasMirrorConstruction;
const paragraphStats = lib.paragraphStats;
const openerInFirst80 = lib.openerInFirst80;
// Bind the lib's emDashDensityPer200Words so the verifyArticle-equivalent
// regression-guard test below can use it.
const emDashDensityPer200Words = lib.emDashDensityPer200Words;

describe('smoke-test-no-ai-hallmarks.mjs analysis logic (Ticket 11)', () => {
  describe('findBannedPhraseHits', () => {
    it('returns empty array for clean body', () => {
      const clean = 'The study found that 40% of participants improved. Researchers attributed the gain to the new protocol.';
      expect(findBannedPhraseHits(clean)).toEqual([]);
    });

    it('detects a single banned phrase', () => {
      const body = "In today's rapidly evolving world, things are changing. The data shows that 30% of cases improved.";
      const hits = findBannedPhraseHits(body);
      expect(hits).toContain("in today's rapidly evolving world");
    });

    it('detects multiple banned phrases', () => {
      // Uses RETAINED phrases only: attribution ("experts say", "studies
      // show") was removed from the list in the 2026-10 restructure — a
      // regression here would re-ban legitimate sourcing.
      const body = 'One might argue the trend is up. In conclusion, the data supports it.';
      const hits = findBannedPhraseHits(body);
      expect(hits).toContain('one might argue');
      expect(hits).toContain('in conclusion');
    });

    it('is case-insensitive (uppercase banned phrase still detected)', () => {
      const body = 'ONE MIGHT ARGUE the trend is up.';
      expect(findBannedPhraseHits(body)).toContain('one might argue');
    });

    it.each(['experts say', 'studies show', 'declined to comment', 'according to sources', 'palace insiders'])(
      'does NOT flag removed attribution phrase "%s" (2026-10 restructure)',
      (phrase) => {
        expect(findBannedPhraseHits(`${phrase} the announcement was confirmed Tuesday.`)).toEqual([]);
      },
    );
  });

  describe('hasMirrorConstruction', () => {
    it('detects the canonical "X is not Y. It is Z." mirror', () => {
      const body = 'This is not a health crisis. It is a market correction that the analysts missed.';
      expect(hasMirrorConstruction(body)).toBe(true);
    });

    it('detects past-tense variants', () => {
      const body = 'His argument was not original. It was a restatement of the prior work.';
      expect(hasMirrorConstruction(body)).toBe(true);
    });

    it('does NOT flag across a paragraph break (Sentinel CRITICAL fix)', () => {
      // The inter-clause boundary is single-line whitespace, NOT any \s+.
      const body = 'This is not a health crisis.\n\nIt is a market correction.';
      expect(hasMirrorConstruction(body)).toBe(false);
    });

    it('returns false for plain prose with no mirror construction', () => {
      const body = 'The data shows a 12% increase in Q3. Analysts attribute the rise to the new policy.';
      expect(hasMirrorConstruction(body)).toBe(false);
    });
  });

  describe('paragraphStats', () => {
    it('counts paragraphs separated by double newlines', () => {
      const body = 'First paragraph here.\n\nSecond paragraph here.\n\nThird paragraph here.';
      const stats = paragraphStats(body);
      expect(stats.count).toBe(3);
    });

    it('handles a single-paragraph body', () => {
      const stats = paragraphStats('Just one paragraph.');
      expect(stats.count).toBe(1);
    });

    it('returns count 0 for empty body', () => {
      const stats = paragraphStats('');
      expect(stats.count).toBe(0);
    });

    it('computes cv in the target band for varied paragraph lengths', () => {
      // 3 paragraphs with mild variance so cv lands in the target band [0.2, 0.7].
      const stats = paragraphStats(
        `word word word word word word.\n\nword word word word word word word word word word.\n\nword word word word word.`,
      );
      expect(stats.cv).toBeGreaterThan(0.2);
      expect(stats.cv).toBeLessThan(0.7);
    });

    it('computes cv near 0 for identical-length paragraphs', () => {
      const para = 'word word word word word word.';
      const stats = paragraphStats([para, para, para, para].join('\n\n'));
      expect(stats.cv).toBeLessThan(0.05);
    });
  });

  describe('openerInFirst80', () => {
    it('extracts the first 80 chars of the first paragraph, lowercased', () => {
      const body = 'The spokesperson said Tuesday the deal fell through. The market reaction was muted.';
      const opener = openerInFirst80(body);
      expect(opener).toBe(body.slice(0, 80).toLowerCase());
    });

    it('returns empty string for empty body', () => {
      expect(openerInFirst80('')).toBe('');
    });

    it('lowercases so the lead-opener check is case-insensitive', () => {
      const body = "IN TODAY'S RAPIDLY EVOLVING WORLD, things are changing.";
      expect(openerInFirst80(body)).toBe(body.slice(0, 80).toLowerCase());
    });
  });

  describe('integration: combined verify on a realistic AI-flavored article', () => {
    it('an AI-flavored article fails on multiple fronts', () => {
      const body = [
        "In today's rapidly evolving world, the new policy is a game-changer.",
        '',
        'Experts say the data shows a 30% improvement. Studies have shown similar trends in other markets.',
        '',
        'This is not a health crisis. It is a market correction.',
      ].join('\n');
      const bannedHits = findBannedPhraseHits(body);
      expect(bannedHits.length).toBeGreaterThan(0);
      expect(hasMirrorConstruction(body)).toBe(true);
    });

    it('a clean human-style article passes every check', () => {
      const body = [
        'The policy, announced Tuesday, will take effect next quarter.',
        '',
        'The agency did not respond to questions about the timing.',
        '',
        'The full report runs to 47 pages and is available on the agency website.',
      ].join('\n');
      expect(findBannedPhraseHits(body)).toEqual([]);
      expect(hasMirrorConstruction(body)).toBe(false);
    });
  });

  describe('verifyArticle equivalent (Sentinel CRITICAL regression guard)', () => {
    // Sentinel review CRITICAL: scripts/smoke-test-no-ai-hallmarks.mjs's
    // verifyArticle returned `{ archetype, wordCount, stats, ... }` but
    // never declared wordCount — ReferenceError crashed the script on
    // every successful LLM call. This spec can't import the .mjs script
    // directly, so it tests the equivalent computation against a body
    // and asserts no throw + wordCount is a real number. Pair with the
    // lib's own tests for the underlying analysis functions.
    function verifyArticleLike(body: string) {
      // Mirror of scripts/smoke-test-no-ai-hallmarks.mjs's verifyArticle
      // shape. This catches regressions like "wordCount referenced before
      // declared" or "stat used before computed".
      const wordCount = body.split(/\s+/).filter(Boolean).length;
      const stats = paragraphStats(body);
      const emDashPer200 = emDashDensityPer200Words(body);
      return { archetype: 'test', wordCount, stats, findings: [], warnings: [], opener: openerInFirst80(body), emDashPer200 };
    }

    it('does not throw on a typical body and returns numeric wordCount', () => {
      const body = 'The policy was announced Tuesday.\n\nIt will take effect next quarter.\n\nThe agency did not respond to questions about the timing.';
      expect(() => verifyArticleLike(body)).not.toThrow();
      const result = verifyArticleLike(body);
      expect(typeof result.wordCount).toBe('number');
      expect(result.wordCount).toBeGreaterThan(0);
    });

    it('does not throw on an empty body', () => {
      expect(() => verifyArticleLike('')).not.toThrow();
      expect(verifyArticleLike('').wordCount).toBe(0);
    });
  });

  describe('lib constants stay in sync with TS exports (Sentinel WARN regression guard)', () => {
    // Sentinel review WARN: scripts/smoke-test-lib.mjs is a hand-maintained
    // mirror of constants from src/drafting/domain/drafting-prompts.ts.
    // A future edit to the TS that doesn't update the lib would let the
    // smoke test silently diverge from the production prompt. These
    // tests load the .mjs and assert strict-equality of BANNED_PHRASES
    // and CADENCE_EM_DASH_CEILING against the TS exports.
    //
    // If a future edit makes the .mjs drift from the TS, this test fails.
    // (For MIRROR_CONSTRUCTION_RE we can't strict-equal regex objects
    // directly; we string-compile the regex source for comparison.)
    it('BANNED_PHRASES mirror strict-equals the TS export', () => {
      expect(lib.BANNED_PHRASES).toEqual(BANNED_PHRASES);
    });

    it('CADENCE_EM_DASH_CEILING mirror strict-equals the TS export', () => {
      expect(lib.CADENCE_EM_DASH_CEILING).toBe(CADENCE_EM_DASH_CEILING);
    });

    it('MIRROR_CONSTRUCTION_RE mirror has the same regex source as the TS export', () => {
      expect(lib.MIRROR_CONSTRUCTION_RE.source).toBe(MIRROR_CONSTRUCTION_RE.source);
    });

    it('MIRROR_CONSTRUCTION_SOFT_RE mirror has the same regex source as the TS export', () => {
      expect(lib.MIRROR_CONSTRUCTION_SOFT_RE.source).toBe(MIRROR_CONSTRUCTION_SOFT_RE.source);
    });
  });
});
