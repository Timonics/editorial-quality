/**
 * Specs for the targeted span-repair machinery: sentence location,
 * repair-unit collection (dedup + cap), deterministic splicing, response
 * parsing, and the model-facing prompt (including the house no-em-dash
 * rule for model-facing text).
 */
import {
  buildSpanRepairPrompt,
  collectSpanRepairUnits,
  findSentenceForWords,
  MAX_REPAIR_UNITS,
  needleWords,
  parseSpanRepairResponse,
  spliceRepairs,
  type RepairUnitSource,
} from './span-repair';
import type { PlagiarismVerdict } from './plagiarism-check';
import type { SpanRepairUnit } from './ports/llm.port';

const CLEAN_PLAGIARISM: PlagiarismVerdict = { passed: true, spans: [], maxSpanWords: 0 };

function cleanSources(overrides: Partial<RepairUnitSource> = {}): RepairUnitSource {
  return {
    plagiarism: CLEAN_PLAGIARISM,
    verification: null,
    consistency: {
      unledgeredNumerals: [],
      unverifiedQuotes: [],
      unretrievedLinks: [],
      leadClosingDrift: [],
      checked: true,
      passed: true,
    },
    ...overrides,
  };
}

describe('findSentenceForWords', () => {
  const body = 'First sentence here. The trial ran for fourteen months across three sites. Last one.';

  it('locates the sentence and paragraph containing the needle words', () => {
    const found = findSentenceForWords(body, needleWords('the trial ran for fourteen months across three sites'));
    expect(found?.sentence).toBe('The trial ran for fourteen months across three sites.');
    expect(found?.paragraph).toBe(body);
  });

  it('is case-insensitive', () => {
    const found = findSentenceForWords(body, needleWords('THE TRIAL RAN FOR FOURTEEN MONTHS'));
    expect(found?.sentence).toBe('The trial ran for fourteen months across three sites.');
  });

  it('returns null when the words do not appear', () => {
    expect(findSentenceForWords(body, needleWords('quantum entanglement breakthrough'))).toBeNull();
  });

  it('returns null for an empty needle', () => {
    expect(findSentenceForWords(body, [])).toBeNull();
  });
});

describe('collectSpanRepairUnits', () => {
  const copiedSentence = 'The trial ran for fourteen months across three sites.';
  const body = `A frame before. ${copiedSentence} A frame after.`;

  it('builds a plagiarism unit with the sentence, rule, and conflicting source passage', () => {
    const units = collectSpanRepairUnits(
      body,
      cleanSources({
        plagiarism: {
          passed: false,
          maxSpanWords: 9,
          spans: [{ text: 'the trial ran for fourteen months across three sites', sourceUrl: 'https://example.com/study', wordCount: 9 }],
        },
      }),
    );
    expect(units).toHaveLength(1);
    expect(units[0].kind).toBe('plagiarism');
    expect(units[0].sentence).toBe(copiedSentence);
    expect(units[0].rule).toContain('verbatim');
    expect(units[0].conflictingEvidence).toContain('https://example.com/study');
  });

  it('builds a contradicted-claim unit with the verifier note as conflicting evidence', () => {
    const units = collectSpanRepairUnits(
      body,
      cleanSources({
        verification: {
          verdicts: [
            {
              claim: 'The trial ran for fourteen months',
              verdict: 'contradicted',
              evidenceUrl: 'https://example.com/study',
              note: 'source says the trial is still running',
            },
          ],
          internalContradictions: [],
          misrepresentations: [],
        },
      }),
    );
    expect(units).toHaveLength(1);
    expect(units[0].kind).toBe('contradicted_claim');
    expect(units[0].conflictingEvidence).toContain('source says the trial is still running');
  });

  it('builds an unretrieved-link unit for a citation URL not in the evidence set', () => {
    const linkBody = 'The report is worth reading. See [the tracker](https://unretrieved.example/t) for details.';
    const units = collectSpanRepairUnits(
      linkBody,
      cleanSources({
        consistency: {
          unledgeredNumerals: [],
          unverifiedQuotes: [],
          unretrievedLinks: ['https://unretrieved.example/t'],
          leadClosingDrift: [],
          checked: true,
          passed: false,
        },
      }),
    );
    expect(units).toHaveLength(1);
    expect(units[0].kind).toBe('unretrieved_link');
    expect(units[0].sentence).toContain('https://unretrieved.example/t');
  });

  it('dedupes by sentence when two signals flag the same sentence', () => {
    const units = collectSpanRepairUnits(
      body,
      cleanSources({
        plagiarism: {
          passed: false,
          maxSpanWords: 9,
          spans: [{ text: 'the trial ran for fourteen months across three sites', sourceUrl: 'https://example.com/study', wordCount: 9 }],
        },
        verification: {
          verdicts: [{ claim: 'The trial ran for fourteen months', verdict: 'contradicted', evidenceUrl: 'https://example.com/study' }],
          internalContradictions: [],
          misrepresentations: [],
        },
      }),
    );
    expect(units).toHaveLength(1);
    // Plagiarism wins priority: it is the ship-stopper class.
    expect(units[0].kind).toBe('plagiarism');
  });

  it('drops claims whose text cannot be located in the body (verifier paraphrase)', () => {
    const units = collectSpanRepairUnits(
      body,
      cleanSources({
        verification: {
          verdicts: [{ claim: 'the study was a triumph of modern science', verdict: 'contradicted', evidenceUrl: null }],
          internalContradictions: [],
          misrepresentations: [],
        },
      }),
    );
    expect(units).toHaveLength(0);
  });

  it('caps the batch at MAX_REPAIR_UNITS', () => {
    const urls = Array.from({ length: MAX_REPAIR_UNITS + 4 }, (_, i) => `https://unretrieved.example/${i}`);
    const linkBody = urls.map((u) => `Sentence citing ${u} here.`).join(' ');
    const units = collectSpanRepairUnits(
      linkBody,
      cleanSources({
        consistency: {
          unledgeredNumerals: [],
          unverifiedQuotes: [],
          unretrievedLinks: urls,
          leadClosingDrift: [],
          checked: true,
          passed: false,
        },
      }),
    );
    expect(units).toHaveLength(MAX_REPAIR_UNITS);
  });
});

describe('spliceRepairs', () => {
  const original = 'Before. The trial ran for fourteen months across three sites. After.';
  const units: SpanRepairUnit[] = [
    {
      kind: 'plagiarism',
      sentence: 'The trial ran for fourteen months across three sites.',
      paragraph: original,
      rule: 'Rewrite it.',
      conflictingEvidence: null,
    },
  ];

  it('replaces the unique sentence deterministically', () => {
    const out = spliceRepairs(original, units, [{ index: 0, replacement: 'Researchers tracked the work at three sites over fourteen months.' }]);
    expect(out.repaired).toBe(1);
    expect(out.failed).toBe(0);
    expect(out.body).toBe('Before. Researchers tracked the work at three sites over fourteen months. After.');
  });

  it('rejects an unchanged replacement (fixes nothing)', () => {
    const out = spliceRepairs(original, units, [{ index: 0, replacement: units[0].sentence }]);
    expect(out.repaired).toBe(0);
    expect(out.failed).toBe(1);
    expect(out.body).toBe(original);
  });

  it('rejects an empty replacement and a multi-line replacement', () => {
    expect(spliceRepairs(original, units, [{ index: 0, replacement: '  ' }]).failed).toBe(1);
    expect(spliceRepairs(original, units, [{ index: 0, replacement: 'Two\nlines.' }]).failed).toBe(1);
  });

  it('counts a missing repair (model declined the unit) as failed and leaves the body alone', () => {
    const out = spliceRepairs(original, units, []);
    expect(out).toEqual({ body: original, repaired: 0, failed: 1 });
  });

  it('refuses to replace a sentence that occurs twice (ambiguous) but still repairs other units', () => {
    const twice = 'Repeat. Same sentence here. Middle. Same sentence here. End.';
    const twoUnits: SpanRepairUnit[] = [
      { kind: 'plagiarism', sentence: 'Same sentence here.', paragraph: twice, rule: 'r', conflictingEvidence: null },
      { kind: 'plagiarism', sentence: 'Middle.', paragraph: twice, rule: 'r', conflictingEvidence: null },
    ];
    const out = spliceRepairs(twice, twoUnits, [
      { index: 0, replacement: 'Fixed one.' },
      { index: 1, replacement: 'Fixed two.' },
    ]);
    expect(out.repaired).toBe(1);
    expect(out.failed).toBe(1);
    expect(out.body).toContain('Same sentence here.');
    expect(out.body).toContain('Fixed two.');
  });
});

describe('parseSpanRepairResponse', () => {
  it('parses a bare JSON object', () => {
    expect(parseSpanRepairResponse('{"repairs": [{"index": 0, "replacement": "Fixed."}]}')).toEqual([
      { index: 0, replacement: 'Fixed.' },
    ]);
  });

  it('parses a fenced JSON block', () => {
    expect(parseSpanRepairResponse('```json\n{"repairs": [{"index": 1, "replacement": "Done."}]}\n```')).toEqual([
      { index: 1, replacement: 'Done.' },
    ]);
  });

  it('returns null on garbage or a wrong shape', () => {
    expect(parseSpanRepairResponse('not json at all')).toBeNull();
    expect(parseSpanRepairResponse('{"repairs": [{"index": "zero"}]}')).toBeNull();
  });
});

describe('buildSpanRepairPrompt', () => {
  it('renders every unit with its rule and conflicting evidence, and forbids new facts', () => {
    const prompt = buildSpanRepairPrompt([
      {
        kind: 'plagiarism',
        sentence: 'Copied sentence one.',
        paragraph: 'Para one. Copied sentence one.',
        rule: 'Rewrite it.',
        conflictingEvidence: 'Verbatim copy of https://example.com',
      },
      {
        kind: 'unretrieved_link',
        sentence: 'See the tracker for more.',
        paragraph: 'See the tracker for more.',
        rule: 'Remove the link.',
        conflictingEvidence: null,
      },
    ]);
    expect(prompt).toContain('ITEM 0 [plagiarism]');
    expect(prompt).toContain('ITEM 1 [unretrieved_link]');
    expect(prompt).toContain('Copied sentence one.');
    expect(prompt).toContain('Verbatim copy of https://example.com');
    expect(prompt).toContain('Never introduce a new fact');
    expect(prompt).toContain('One sentence in, one sentence out');
  });

  it('contains no em-dash or en-dash (house style for model-facing text)', () => {
    const prompt = buildSpanRepairPrompt([
      {
        kind: 'contradicted_claim',
        sentence: 'A claim that conflicts.',
        paragraph: 'A claim that conflicts.',
        rule: 'Fix it.',
        conflictingEvidence: 'source says otherwise',
      },
    ]);
    expect(prompt).not.toContain('—');
    expect(prompt).not.toContain('–');
  });
});
