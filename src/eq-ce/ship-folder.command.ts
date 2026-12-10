/**
 * eq-ce ship-folder — ships a REVIEWED draft from ~/.eq-ce/ship/<jobId>.md
 * straight to Calliope, bypassing the job store entirely.
 *
 * Why this exists (operator workflow, 2026-10): articles the pipeline
 * drafted are reviewed and fixed offline, saved back as one markdown file
 * per original jobId, and shipped one-by-one through the dashboard. The
 * file is the source of truth: this command re-reads and re-parses it at
 * ship time (the dashboard dialog only prefills from it), so an edit to
 * the .md between prefill and ship is never lost.
 *
 * Shares the exact write path with `eq-ce ship` via shipSavedDraft — same
 * COMPLETED gate, same ship-stopper holds gate, same read-back
 * verification, same draft-by-default publish semantics (`--publish`
 * opts in to publishing immediately). On top of that it fails
 * closed on ship-folder files with no `holds:` frontmatter line at all
 * (see assertHoldsFrontmatterPresent). The blog ships to the env-configured
 * blog uuid exactly like every other ship path (no per-call override).
 */
import { join } from 'path';
import { CommonFlags, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import { SHIP_FOLDER_HOME, ShipFolderStore } from '../publishing/infrastructure/ship-folder/ship-folder.store';
import type { ShipFolderDraft } from '../publishing/domain/ship-folder-draft';
import type { PublishDraftResult } from '../publishing/application/use-cases/publish-draft.use-case';
import { formatShipResult, shipSavedDraft } from './ship.command';

/**
 * Fail-closed holds gating (review follow-up to batch B4): a ship-folder
 * file whose frontmatter has NO `holds:` line was written before the holds
 * data existed — the shared gate would see [] and let it through unseen.
 * Refusing here forces the operator to look at the draft and either copy
 * the job's real holds into the frontmatter or explicitly write
 * `holds: []` to record "reviewed by hand, nothing blocking". An explicit
 * empty list still ships; an absent line never does.
 */
export function assertHoldsFrontmatterPresent(parsed: ShipFolderDraft, sourceLabel: string): void {
  if (!parsed.holdsPresent) {
    throw new Error(
      `"${sourceLabel}" has no holds: frontmatter line (written before batch B4) — the ship gate cannot verify ` +
        'it is free of ship-stopper holds. Review the draft, then add the job\'s real `holds: [...]` line, or ' +
        '`holds: []` after manual review, and ship again.',
    );
  }
}

async function shipFolderAction(flags: CommonFlags, logger: RunLogger): Promise<PublishDraftResult> {
  if (!flags.jobId) {
    throw new Error('ship-folder requires a jobId argument (the <jobId>.md file name in the ship folder)');
  }
  const shipDir = flags.shipDir ?? SHIP_FOLDER_HOME;

  // The store validates the uuid (no path traversal) and parses the file.
  const parsed = await new ShipFolderStore(shipDir).read(flags.jobId);

  // Fail closed before anything else: files written before batch B4 have
  // no holds line and must not slip past the gate as an empty list.
  assertHoldsFrontmatterPresent(parsed, join(shipDir, `${flags.jobId}.md`));

  const saved = {
    writerSlug: parsed.writerSlug ?? undefined,
    status: parsed.status ?? undefined,
    title: parsed.title ?? undefined,
    excerpt: parsed.excerpt ?? undefined,
    body: parsed.body,
    metadata: { metaDescription: parsed.metaDescription ?? '', tags: [...parsed.tags] },
    // Batch B4: the manifest frontmatter carries the job's ship-stopper
    // holds, so the shared shipSavedDraft gate can refuse held drafts.
    holds: [...parsed.holds],
  };

  return shipSavedDraft(saved, join(shipDir, `${flags.jobId}.md`), flags, logger);
}

export function shipFolderLifecycle() {
  const run = withRunLifecycle(
    'ship-folder',
    new RunLogger(),
    shipFolderAction,
    (result: unknown) => formatShipResult(result as PublishDraftResult),
  );
  // Commander passes the positional <jobId> as the first argument and the
  // options object second — merge so withRunLifecycle's whitelist re-keys
  // it into CommonFlags.jobId like every other flag.
  return async (jobId: string, rawFlags: Record<string, unknown>) => run({ ...rawFlags, jobId });
}
