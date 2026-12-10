/**
 * Specs for the batch B4 ship gate in the eq-ce ship CLI, plus the
 * ship-folder command's fail-closed holds gating. The gates must refuse
 * held/ungated drafts BEFORE the Nest context boots or Calliope is touched,
 * so these tests assert on the pre-boot throw only — no Nest, no network.
 */
import { assertNoBlockingHolds, shipSavedDraft } from './ship.command';
import { assertHoldsFrontmatterPresent } from './ship-folder.command';
import { parseShipFolderMarkdown } from '../publishing/domain/ship-folder-draft';
import type { CommonFlags } from './common';
import type { RunLogger } from './run-logger';
import { SHIP_BLOCKING_HOLDS } from '../publishing/domain/ship-blocking-holds';

const NOOP_FLAGS: CommonFlags = {
  site: 'pilot.example',
  since: '2026-01-01',
  threshold: 80,
  maxRewrites: 3,
  dryRun: false,
  json: false,
  draft: 'dummy.json',
  category: undefined,
  slug: undefined,
  payloadOverride: undefined,
};

function noopLogger(): RunLogger {
  return {
    recordStep: jest.fn(),
    recordApiCall: jest.fn(),
  } as unknown as RunLogger;
}

describe('assertNoBlockingHolds (batch B4 ship gate)', () => {
  it.each(SHIP_BLOCKING_HOLDS)('throws naming the hold when the saved draft carries "%s"', (hold) => {
    expect(() => assertNoBlockingHolds({ holds: [hold] }, 'draft.json')).toThrow(/held/);
    expect(() => assertNoBlockingHolds({ holds: [hold] }, 'draft.json')).toThrow(hold);
  });

  it('does not throw for non-blocking or missing holds', () => {
    expect(() => assertNoBlockingHolds({ holds: ['unrelated-note'] }, 'draft.json')).not.toThrow();
    expect(() => assertNoBlockingHolds({ holds: [] }, 'draft.json')).not.toThrow();
    expect(() => assertNoBlockingHolds({}, 'draft.json')).not.toThrow(); // pre-B4 saved files
  });
});

describe('shipSavedDraft gate ordering', () => {
  it('refuses a held COMPLETED draft before the status/required-field checks', async () => {
    // Status is COMPLETED and every required field is present — the refusal
    // can only come from the hold gate. If the gate regressed past the Nest
    // boot this test would hang/touch the network instead of throwing.
    const saved = {
      status: 'COMPLETED',
      writerSlug: 'alex-rivera',
      title: 'A real title',
      excerpt: 'An excerpt.',
      body: 'Body.',
      metadata: { metaDescription: 'meta', tags: ['news'] },
      holds: ['research-collapse'],
    };
    await expect(shipSavedDraft(saved, 'draft.json', NOOP_FLAGS, noopLogger())).rejects.toThrow(/held/);
    await expect(shipSavedDraft(saved, 'draft.json', NOOP_FLAGS, noopLogger())).rejects.toThrow(/research-collapse/);
  });

  it('keeps the non-held status gate working (not-COMPLETED still refuses, holds empty)', async () => {
    const saved = {
      status: 'FAILED',
      writerSlug: 'alex-rivera',
      title: 'A real title',
      body: 'Body.',
      metadata: { metaDescription: 'meta', tags: [] },
      holds: [],
    };
    await expect(shipSavedDraft(saved, 'draft.json', NOOP_FLAGS, noopLogger())).rejects.toThrow(/not COMPLETED/);
  });

  it('rejects a missing/unreadable --payload-override file before the Nest boot', async () => {
    const saved = {
      status: 'COMPLETED',
      writerSlug: 'alex-rivera',
      title: 'A real title',
      body: 'Body.',
      metadata: { metaDescription: 'meta', tags: [] },
      holds: [],
    };
    await expect(
      shipSavedDraft(
        saved,
        'draft.json',
        { ...NOOP_FLAGS, payloadOverride: 'definitely-not-there.json' },
        noopLogger(),
      ),
    ).rejects.toThrow(/payload override/);
  });
});

describe('assertHoldsFrontmatterPresent (fail-closed ship-folder gate)', () => {
  it('throws for a pre-B4 file with no holds line, even when status is COMPLETED', () => {
    // Status COMPLETED, every field present — the refusal can only come
    // from the missing holds line. This is the regression the review
    // flagged: legacy files used to parse to [] and sail through.
    const legacy = parseShipFolderMarkdown(
      ['---', 'status: COMPLETED', 'writerSlug: alex-rivera', '---', '# T', '', 'B.'].join('\n'),
    );
    expect(legacy.holds).toEqual([]); // the exact shape that used to slip past
    expect(() => assertHoldsFrontmatterPresent(legacy, 'x.md')).toThrow(/no holds: frontmatter line/);
  });

  it('throws naming the source label so the operator knows which file refused', () => {
    const legacy = parseShipFolderMarkdown(['---', 'status: COMPLETED', '---', '# T', '', 'B.'].join('\n'));
    expect(() => assertHoldsFrontmatterPresent(legacy, '/root/.eq-ce/ship/job.md')).toThrow(/job\.md/);
  });

  it('does not throw when the holds line is present, even with an empty list', () => {
    // holds: [] is the operator's explicit "reviewed by hand, nothing
    // blocking" record — that must still ship.
    const clean = parseShipFolderMarkdown(['---', 'status: COMPLETED', 'holds: []', '---', '# T', '', 'B.'].join('\n'));
    expect(() => assertHoldsFrontmatterPresent(clean, 'x.md')).not.toThrow();

    // Presence is all this gate checks — the shared shipSavedDraft gate
    // refuses the actual hold downstream.
    const held = parseShipFolderMarkdown(['---', 'status: COMPLETED', 'holds: [research-collapse]', '---', '# T', '', 'B.'].join('\n'));
    expect(() => assertHoldsFrontmatterPresent(held, 'x.md')).not.toThrow();
  });
});
