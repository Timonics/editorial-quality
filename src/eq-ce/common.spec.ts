/**
 * withRunLifecycle re-key step (src/eq-ce/common.ts) — the silent failure
 * we hit 2026-08-24: registerCommonFlags wired `--category`/`--slug`/
 * `--published-at` on the commander subcommand, but the flags object passed
 * to action handlers never copied them out of rawFlags. Every `eq-ce ship`
 * silently lost the operator's category/slug at the boundary, producing
 * uncategorized posts and the "warning: no --category given" stderr line.
 *
 * These tests pin the re-key step directly so a regression of the same shape
 * (declare a field on CommonFlags + registerCommonFlags, forget to re-key)
 * is caught by CI instead of by an operator in the CMS.
 */
import { Command } from 'commander';
import { withRunLifecycle, registerCommonFlags, registerShipFlags, slugifyWriterName, type CommonFlags } from './common';
import { RunLogger } from './run-logger';

/**
 * Registration split (review finding: ship-only flag registration) —
 * the ship flags (--category, --slug, the cover-image flags, --tag-ids,
 * --payload-override) used to be registered by registerCommonFlags on
 * EVERY subcommand, so `eq-ce research --category ...` parsed cleanly and
 * then silently dropped the flag. They now live in registerShipFlags,
 * which cli.ts applies to the ship and ship-folder subcommands only —
 * the only two that write through shipSavedDraft (the function that
 * actually reads these flags). These tests pin that split so a future
 * refactor can't quietly move the flags back onto the common surface
 * (or drop them off ship/ship-folder, which external callers use).
 */
describe('ship-only flag registration split', () => {
  // commander v4's Option.name() returns the long flag verbatim (kebab-case);
  // the camelCase CommonFlags keys only appear after parsing normalizes argv.
  const SHIP_ONLY = [
    'category', 'slug',
    'cover-image-url', 'cover-image-alt', 'cover-image-caption', 'cover-image-credit', 'cover-image-width', 'cover-image-height',
    'tag-ids', 'payload-override', 'publish', 'blog-uuid', 'client-key',
  ];

  const optionNames = (cmd: Command): string[] =>
    (cmd.options as Array<{ name: () => string }>).map((o) => o.name());

  it('registerCommonFlags does not register ship-only flags on the shared surface', () => {
    const cmd = registerCommonFlags(new Command('research'));
    const names = optionNames(cmd);
    for (const flag of SHIP_ONLY) {
      expect(names).not.toContain(flag);
    }
  });

  it('registerShipFlags registers exactly the ship-only surface', () => {
    const cmd = registerShipFlags(new Command('ship'));
    expect(optionNames(cmd)).toEqual(SHIP_ONLY);
  });
});

// CommonFlags is a typed interface; the action receives (flags, logger) where
// flags is the re-keyed CommonFlags. We type the captures against CommonFlags
// directly, no `as never` needed — and assert on the re-keyed fields.
describe('withRunLifecycle re-key step', () => {
  it('preserves category/slug/cover image/tag ids from rawFlags into flags passed to the action', async () => {
    let captured: CommonFlags | undefined;
    const action = (flags: CommonFlags): Promise<unknown> => {
      captured = flags;
      return Promise.resolve({ ok: true });
    };

    const lifecycle = withRunLifecycle('ship', new RunLogger(), action, () => 'ok');
    await lifecycle({
      site: 'pilot.example',
      writer: 'alex-rivera',
      // Mimic what commander passes after registerCommonFlags normalizes
      // kebab-case flags to camelCase keys.
      category: 'cat-1',
      slug: 'some-title',
      coverImageUrl: 'https://img.example.com/a.jpg',
      coverImageAlt: 'Alt',
      coverImageWidth: 1200,
      coverImageHeight: 630,
      tagIds: 'tag-1,tag-2',
      since: '90d',
    });

    expect(captured).toBeDefined();
    expect(captured!.category).toBe('cat-1');
    expect(captured!.slug).toBe('some-title');
    expect(captured!.coverImageUrl).toBe('https://img.example.com/a.jpg');
    expect(captured!.coverImageAlt).toBe('Alt');
    expect(captured!.coverImageWidth).toBe(1200);
    expect(captured!.coverImageHeight).toBe(630);
    expect(captured!.tagIds).toBe('tag-1,tag-2');
  });

  it('preserves publish from rawFlags into flags passed to the action (explicit false stays false)', async () => {
    let captured: CommonFlags | undefined;
    const action = (flags: CommonFlags): Promise<unknown> => {
      captured = flags;
      return Promise.resolve({ ok: true });
    };

    const lifecycle = withRunLifecycle('ship', new RunLogger(), action, () => 'ok');
    await lifecycle({ site: 'pilot.example', publish: true });
    expect(captured!.publish).toBe(true);

    // Explicit false must survive re-keying as false (not be dropped to
    // undefined) — the use case's raw-override conflict check distinguishes
    // "operator chose draft" (false) from "no decision" (undefined).
    await lifecycle({ site: 'pilot.example', publish: false });
    expect(captured!.publish).toBe(false);

    await lifecycle({ site: 'pilot.example' });
    expect(captured!.publish).toBe(false);
  });

  it('tolerates missing category/slug — fields are undefined, not the whole action failing', async () => {
    let captured: CommonFlags | undefined;
    const action = (flags: CommonFlags): Promise<unknown> => {
      captured = flags;
      return Promise.resolve({ ok: true });
    };

    const lifecycle = withRunLifecycle('ship', new RunLogger(), action, () => 'ok');
    // No --category/--slug passed at all (default CLI behaviour
    // before this turn's fix — the flag was registered but the re-key silently
    // dropped it, so flags.category was always undefined here regardless of argv).
    await lifecycle({
      site: 'pilot.example',
      since: '90d',
    });

    expect(captured).toBeDefined();
    expect(captured!.category).toBeUndefined();
    expect(captured!.slug).toBeUndefined();
    expect(captured!.coverImageUrl).toBeUndefined();
  });

  it('still re-keys the existing required flag (--site) after the addition', async () => {
    let captured: CommonFlags | undefined;
    const action = (flags: CommonFlags): Promise<unknown> => {
      captured = flags;
      return Promise.resolve([]);
    };

    const lifecycle = withRunLifecycle('research', new RunLogger(), action, () => 'ok');
    await lifecycle({
      site: 'pilot.example',
      since: '90d',
      writer: 'alex-rivera',
    });

    expect(captured).toBeDefined();
    expect(captured!.site).toBe('pilot.example');
    expect(captured!.writer).toBe('alex-rivera');
    expect(captured!.since).toBe('90d');
  });
});

describe('slugifyWriterName', () => {
  it("matches Calliope's slug rule, so author names with punctuation still match", () => {
    expect(slugifyWriterName('Jordan Blake')).toBe('jordan-blake');
    expect(slugifyWriterName("Conan O'Brien")).toBe('conan-obrien');
    expect(slugifyWriterName('  Ana  María ')).toBe('ana-mara');
  });

  it('leaves an author id unchanged', () => {
    expect(slugifyWriterName('1ae12168-f64a-4873-a140-adc06e6723c2')).toBe('1ae12168-f64a-4873-a140-adc06e6723c2');
  });
});
