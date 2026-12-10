/* eslint-disable no-console */
/**
 * GTA 6 draft regression set — evaluation harness (external review, 2026-10).
 *
 * The external review of four real GTA 6 ship drafts directed:
 *
 *   1. Use the four GTA drafts as a regression set, with defects per
 *      1,000 words as the metric across prompt versions.
 *   2. Track template-skeleton diversity across articles — the same H2
 *      pattern repeating is a stronger tell than any phrase.
 *   3. Keep a human spot-check on a sample (the manual-llm queue).
 *
 * This spec is the deterministic half of that harness. Every deterministic
 * production checker runs over the golden fixtures in
 * `src/eval/fixtures/gta-unlock-{1..4}.md`:
 *
 *   - scripts/smoke-test-lib.mjs: findBannedPhraseHits, hasMirrorConstruction,
 *     checkStructuralTells (loaded the same way src/scripts/smoke-test.spec.ts
 *     loads the lib, so the mjs checkers and the TS checkers run in lock-step).
 *   - src/drafting/domain/repetition-check.ts: checkRepetition. NOTE: the
 *     review brief said "from smoke-test-lib.mjs", but checkRepetition has no
 *     mjs mirror — its production home is the TS module, exactly how
 *     draft-article.use-case.ts calls it. Importing it here is the production
 *     call shape.
 *   - src/drafting/domain/drafting-prompts.ts: MIRROR_CONSTRUCTION_RE over the
 *     body normalized through normalizeForCadenceMatching (production
 *     behavior), asserted in sync with the lib mirror.
 *
 * Regression gate: every defect marked `expected-caught` in
 * `fixtures/documented-defects.json` must be flagged by its named checker.
 * A prompt/checker change that stops catching a known defect fails CI.
 * Entries marked `known-missed` are asserted to STAY missed — the review
 * classed them as deterministically catchable but the checkers currently
 * miss them (em-dash-boundary mirrors, paraphrased hedge repetition,
 * non-formula tidy closers), so a checker improvement flips this spec and
 * forces the JSON to be upgraded to `expected-caught`. `manual-llm` entries
 * are semantic: logged as NEEDS-LLM-VERIFIER, never asserted.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { checkRepetition, type RepetitionCheckResult } from '../drafting/domain/repetition-check';
import { checkStructuralTells, type StructuralTellsResult } from '../drafting/domain/structural-tells';
import {
  normalizeForCadenceMatching,
  MIRROR_CONSTRUCTION_RE,
  MIRROR_CONSTRUCTION_SOFT_RE,
} from '../drafting/domain/drafting-prompts';

// ── Load scripts/smoke-test-lib.mjs (same pattern as src/scripts/smoke-test.spec.ts:
// ts-jest doesn't transform .mjs, so evaluate the source in a sandboxed Function). ──
const libSource = readFileSync(
  join(__dirname, '..', '..', 'scripts', 'smoke-test-lib.mjs'),
  'utf8',
);
const libBody = libSource.replace(/^export\s+/gm, '');
const libExports = [
  'findBannedPhraseHits',
  'hasMirrorConstruction',
  'hasSoftMirrorConstruction',
  'checkStructuralTells',
  'MIRROR_CONSTRUCTION_RE',
  'MIRROR_CONSTRUCTION_SOFT_RE',
];
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call */
const libInit = new Function(libBody + `\nreturn { ${libExports.join(', ')} };`);
const lib = libInit() as {
  findBannedPhraseHits: (body: string) => string[];
  hasMirrorConstruction: (body: string) => boolean;
  hasSoftMirrorConstruction: (body: string) => boolean;
  checkStructuralTells: (body: string) => StructuralTellsResult;
  MIRROR_CONSTRUCTION_RE: RegExp;
  MIRROR_CONSTRUCTION_SOFT_RE: RegExp;
};
/* eslint-enable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call */

// ── Documented defects (fixtures/documented-defects.json is not linted or
// compiled; parse it explicitly rather than relying on resolveJsonModule). ──
type DefectStatus = 'expected-caught' | 'known-missed' | 'manual-llm';
type DefectChecker =
  | 'banned-phrase'
  | 'mirror-regex'
  | 'repetition'
  | 'structural'
  | 'lead-closing-drift'
  | 'manual-llm';

interface DocumentedDefect {
  readonly id: string;
  readonly description: string;
  readonly checker: DefectChecker;
  readonly status: DefectStatus;
}

type DocumentedDefects = Record<string, readonly DocumentedDefect[]>;

const documentedDefects = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'documented-defects.json'), 'utf8'),
) as DocumentedDefects;

const FIXTURE_DIR = join(__dirname, 'fixtures');
const fixtureFiles = readdirSync(FIXTURE_DIR)
  .filter((f) => /^gta-unlock-\d\.md$/.test(f))
  .sort();

interface FixtureAnalysis {
  readonly body: string;
  readonly wordCount: number;
  readonly bannedHits: readonly string[];
  readonly mirrorLib: boolean;
  readonly mirrorTs: boolean;
  readonly mirrorSoftLib: boolean;
  readonly mirrorSoftTs: boolean;
  readonly structural: StructuralTellsResult;
  readonly structuralTs: StructuralTellsResult;
  readonly repetition: RepetitionCheckResult;
}

function analyzeFixture(body: string): FixtureAnalysis {
  const normalized = normalizeForCadenceMatching(body);
  return {
    body,
    wordCount: body.split(/\s+/).filter(Boolean).length,
    bannedHits: lib.findBannedPhraseHits(body),
    mirrorLib: lib.hasMirrorConstruction(body),
    mirrorTs: MIRROR_CONSTRUCTION_RE.test(normalized),
    mirrorSoftLib: lib.hasSoftMirrorConstruction(body),
    mirrorSoftTs: MIRROR_CONSTRUCTION_SOFT_RE.test(normalized),
    structural: lib.checkStructuralTells(body),
    structuralTs: checkStructuralTells(body),
    repetition: checkRepetition(body),
  };
}

/** Whether the named deterministic checker flags this fixture at all.
 *  `structural` maps to the closer-formula component — that is the d4 tell. */
function caughtBy(checker: DefectChecker, a: FixtureAnalysis): boolean {
  switch (checker) {
    case 'banned-phrase':
      return a.bannedHits.length > 0;
    case 'mirror-regex':
      // HARD or SOFT both count as "caught" for the regression gate: the
      // soft (comma/dash) variants are warnings in production flow, but the
      // documented real-draft defects they cover must stay detected.
      return a.mirrorTs || a.mirrorSoftTs;
    case 'repetition':
      return a.repetition.repeatedPhrases.length > 0;
    case 'structural':
      return a.structural.closerFormula;
    case 'lead-closing-drift':
    case 'manual-llm':
      return false; // semantic — no deterministic checker, tracked only.
  }
}

/** Total deterministic findings — the numerator of the per-1,000-words metric. */
function countFindings(a: FixtureAnalysis): number {
  return (
    a.bannedHits.length +
    (a.mirrorTs || a.mirrorSoftTs ? 1 : 0) +
    a.structural.pivotOpenerCount +
    (a.structural.closerFormula ? 1 : 0) +
    a.structural.boilerplateHeaders.length +
    a.structural.repeatedPrefixes.length +
    a.repetition.repeatedPhrases.length +
    a.repetition.overusedLinks.length
  );
}

/** Normalized shape signature for a header: lowercase, digits -> '#',
 *  punctuation stripped. Two headers with the same signature are the same
 *  template slot with different surface words. */
function headerSignature(header: string): string {
  return header
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[^a-z0-9#]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

describe('GTA 6 regression set (external review, 2026-10)', () => {
  it('fixture set matches documented-defects.json exactly (no orphan fixtures or entries)', () => {
    const keyed = Object.keys(documentedDefects).filter((k) => !k.startsWith('$'));
    expect([...keyed].sort()).toEqual([...fixtureFiles].sort());
  });

  const analyses = new Map<string, FixtureAnalysis>();
  for (const file of fixtureFiles) {
    analyses.set(file, analyzeFixture(readFileSync(join(FIXTURE_DIR, file), 'utf8')));
  }

  describe.each(fixtureFiles)('%s', (file) => {
    const analysis = analyses.get(file)!;
    const defects = (documentedDefects[file] ?? []).filter((d) => d.status !== undefined);

    it('has a real article body', () => {
      expect(analysis.wordCount).toBeGreaterThan(300);
      expect(analysis.body).toMatch(/^# /m);
    });

    it('lib mirror regex stays in sync with the TS MIRROR_CONSTRUCTION_RE', () => {
      expect(analysis.mirrorLib).toBe(analysis.mirrorTs);
    });

    it('lib soft mirror regex stays in sync with the TS MIRROR_CONSTRUCTION_SOFT_RE', () => {
      expect(analysis.mirrorSoftLib).toBe(analysis.mirrorSoftTs);
    });

    it('lib checkStructuralTells stays in sync with the TS production module', () => {
      expect(analysis.structural).toEqual(analysis.structuralTs);
    });

    it('regression gate: every expected-caught defect is flagged by its named checker', () => {
      for (const defect of defects.filter((d) => d.status === 'expected-caught')) {
        if (!caughtBy(defect.checker, analysis)) {
          throw new Error(
            `documented defect ${defect.id} (${defect.checker}) must be caught: ${defect.description}`,
          );
        }
      }
    });

    it('known-missed defects stay missed (checker improvement must upgrade the JSON)', () => {
      for (const defect of defects.filter((d) => d.status === 'known-missed')) {
        if (caughtBy(defect.checker, analysis)) {
          throw new Error(
            `documented defect ${defect.id} is marked known-missed but is now caught — ` +
              `upgrade its status to expected-caught in documented-defects.json: ${defect.description}`,
          );
        }
      }
    });

    it('logs the per-1,000-words metric and the NEEDS-LLM-VERIFIER queue', () => {
      const findings = countFindings(analysis);
      const perThousand = findings / (analysis.wordCount / 1000);
      console.log(
        `[gta-regression] ${file}: ${findings} findings, ${analysis.wordCount} words, ` +
          `${perThousand.toFixed(2)} defects/1,000 words ` +
          `(banned=${analysis.bannedHits.length}, mirror=${analysis.mirrorTs}, ` +
          `structural=${analysis.structural.pivotOpenerCount + analysis.structural.boilerplateHeaders.length + analysis.structural.repeatedPrefixes.length + (analysis.structural.closerFormula ? 1 : 0)}, ` +
          `repetition=${analysis.repetition.repeatedPhrases.length + analysis.repetition.overusedLinks.length})`,
      );
      for (const defect of defects.filter((d) => d.status === 'manual-llm')) {
        console.log(`[gta-regression] ${file} NEEDS-LLM-VERIFIER ${defect.id}: ${defect.description}`);
      }
    });
  });

  it('logs the aggregate metric across the regression set (across-prompt-versions baseline)', () => {
    let totalFindings = 0;
    let totalWords = 0;
    for (const file of fixtureFiles) {
      const a = analyses.get(file)!;
      totalFindings += countFindings(a);
      totalWords += a.wordCount;
    }
    console.log(
      `[gta-regression] SET: ${totalFindings} findings / ${totalWords} words = ` +
        `${(totalFindings / (totalWords / 1000)).toFixed(2)} defects/1,000 words`,
    );
  });

  describe('template-skeleton diversity (the "same H2 pattern" tell)', () => {
    const signatureFixtures = new Map<string, Set<string>>();
    let totalHeaders = 0;
    for (const file of fixtureFiles) {
      const headers = analyses.get(file)!.body.matchAll(/^#{2,3}\s+(.+)$/gm);
      for (const m of headers) {
        totalHeaders += 1;
        const sig = headerSignature(m[1]);
        if (!signatureFixtures.has(sig)) signatureFixtures.set(sig, new Set());
        signatureFixtures.get(sig)!.add(file);
      }
    }
    const distinctSignatures = signatureFixtures.size;
    const diversityRatio = totalHeaders > 0 ? distinctSignatures / totalHeaders : 0;
    const crossArticle = [...signatureFixtures.entries()].filter(
      ([, fixtures]) => fixtures.size >= 3,
    );

    it('logs header signatures and cross-article repetition', () => {
      console.log(
        `[gta-regression] skeleton: ${distinctSignatures} distinct signatures / ${totalHeaders} headers ` +
          `(diversity ratio ${diversityRatio.toFixed(2)})`,
      );
      for (const [sig, fixtures] of signatureFixtures) {
        const tag = fixtures.size >= 2 ? ` [in ${fixtures.size} fixtures]` : '';
        console.log(`[gta-regression]   header signature: "${sig}"${tag}`);
      }
      if (crossArticle.length === 0) {
        console.log(
          '[gta-regression]   no exact header signature appears in 3+ fixtures ' +
            '(exact-match level); the UK "conflicting reports" H2 appears in all four ' +
            'in different surface words — visible only at the semantic level, which is ' +
            'why the review flags H2-pattern repetition as a template tell.',
        );
      }
      for (const [sig, fixtures] of crossArticle) {
        console.log(
          `[gta-regression]   CROSS-ARTICLE REPEAT: "${sig}" in ${fixtures.size} fixtures: ${[...fixtures].join(', ')}`,
        );
      }
    });

    it('diversity ratio stays above the 0.5 soft baseline', () => {
      // Soft baseline so the number cannot silently rot. Exact-signature
      // diversity is high for this set (all surface wordings differ); the
      // informative repetition signal is the cross-article list above.
      expect(diversityRatio).toBeGreaterThan(0.5);
    });
  });
});
