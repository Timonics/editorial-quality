#!/usr/bin/env node
/* eslint-disable no-console */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
/**
 * eq-ce CLI entrypoint.
 *
 * Standalone commander-based CLI. Each subcommand lives in its own
 * file in src/eq-ce/*.command.ts and is composed here. The CLI is
 * intentionally light — most commands talk to upstream APIs (the
 * Calliope content API) directly, so the operator can run
 * `eq-ce draft --site example.com ...` from their laptop without
 * needing a backend service.
 *
 * Run via: `node dist/eq-ce/cli.js` (after `npm run build`) or via the
 * `eq-ce` bin shortcut in package.json.
 *
 * Refs: ZIN-5625 (EQ-CE-CLI-1), PRD §"What it does".
 */
import { Command } from 'commander';
import { registerCommonFlags, registerShipFlags, notImplementedYet } from './common';
import { ensureDotenvLoaded } from './dotenv';
import { personasLifecycle } from './personas.command';
import { draftLifecycle } from './draft.command';
import { calibrateThresholdLifecycle } from './calibrate-threshold.command';
import { recalibrateWeightsLifecycle } from './recalibrate-weights.command';
import { shipLifecycle } from './ship.command';
import { shipFolderLifecycle } from './ship-folder.command';
import { scoreLifecycle } from './score.command';
import { logsAction } from './logs.command';
import { feedbackSubmitAction, feedbackCategoriesHelp } from './feedback-submit.command';
import { feedbackAction } from './feedback.command';
import { clientSetAction, clientListAction, CLIENT_APP_SECRET_ENV } from './client.command';

// Load .env from cwd at startup so env-driven config is picked up
// automatically. Idempotent; safe to call multiple times.
ensureDotenvLoaded();

const program = new Command();

program
  .name('eq-ce')
  .description('Editorial Quality + Content Engine CLI (operator tool)')
  .version('0.1.0');

// The common flag set is registered on all subcommands AFTER all
// commands are added (see the forEach at the bottom of this file).
// Per EQ-CE-CLI-1 AC bullet 3, each subcommand must accept the
// unified 18-flag surface.

// ---- eq-ce personas (ZIN-5200 / EQ-CE-10) ----
// Real implementation. Uses the existing program.command() chain
// (commander v4 doesn't have program.addCommand). The lifecycle wrapper
// handles run-logger, exit codes, and JSON output consistently with
// the other subcommands.

program
  .command('personas')
  .description('Per-writer persona sanity check (P2 gate before P3).')
  .action(personasLifecycle());

// ---- eq-ce draft (EQ-CE-11/12/13) ----
// Real implementation: persona + web-research + LLM +
// voice-match scoring, end to end. See draft.command.ts's header
// comment for why this (uniquely among eq-ce subcommands) boots a
// NestJS standalone application context instead of duplicating
// transport clients.
program
  .command('draft')
  .description("Draft an article in a writer's voice, with a quantitative voice-match/drift verdict (P1-P3).")
  .action(draftLifecycle());

// ---- eq-ce calibrate-threshold (P3) ----
// Derives a site's EQ quality threshold (overall + per-category floors)
// from a real sample of its own published articles. See
// calibrate-threshold.command.ts for why this also boots a standalone
// Nest context, same reasoning as `draft`.
program
  .command('calibrate-threshold')
  .description("Calibrate a site's EQ quality threshold from a real sample of its own published articles (P3).")
  .action(calibrateThresholdLifecycle());

// ---- eq-ce recalibrate-weights (P5 / EQ-CE-16) ----
// Derives a writer's per-category EQ scoring weights from their
// accumulated editor feedback (eq-ce feedback-submit). See
// recalibrate-weights.command.ts for why this also boots a standalone
// Nest context.
program
  .command('recalibrate-weights')
  .description("Recalibrate a writer's EQ scoring weights from their accumulated editor feedback (P5).")
  .option('--blog-uuid <id>', 'The Calliope blog the writer belongs to (default: CALLIOPE_BLOG_ID)')
  .action(recalibrateWeightsLifecycle());

// ---- eq-ce ship (EQ-CE-14 / P4: Calliope write-back) ----
// Writes a finished draft into Calliope as an article (a DRAFT unless
// --publish) and reads it back to verify the write landed correctly.
// See ship.command.ts's header comment.
program
  .command('ship')
  .description('Write a finished draft into Calliope as a draft article, with read-back verification (P4).')
  .action(shipLifecycle());

// ---- eq-ce ship-folder (reviewed offline drafts -> Calliope) ----
// Ships a reviewed markdown article from ~/.eq-ce/ship/<jobId>.md — same
// write path and gates as `ship`, but the source is the operator's fixed
// .md file instead of a job-store draft. See ship-folder.command.ts.
program
  .command('ship-folder <jobId>')
  .description('Ship a reviewed draft from ~/.eq-ce/ship/<jobId>.md to Calliope as a draft article.')
  .option('--ship-dir <path>', 'Override the ship folder (default: ~/.eq-ce/ship)')
  .action(shipFolderLifecycle());

// ---- eq-ce score (EQ-CE-13/P4: isolated EQ-scoring latency check) ----
// Times a real scoring pass (mechanical metrics + 1 LLM-judge call)
// against a saved draft, in isolation from drafting/web-search — the
// literal "does EQ scoring run a full pass in under 30 seconds" bar.
program
  .command('score')
  .description('Time a real EQ-scoring pass against a saved draft, isolated from drafting/web-search (EQ-CE-13/P4).')
  .action(scoreLifecycle());

// ---- eq-ce verify (stub for EQ-CE-14) ----
program
  .command('verify')
  .description('Read back a shipped article and verify content (P4).')
  .allowUnknownOption()
  .action(() => notImplementedYet('verify', 'EQ-CE-14'));

// ---- eq-ce feedback-watch (stub for EQ-CE-15) ----
// Deliberately still a stub: the original plan was to watch the CMS for
// post edits as editor feedback, but a generic CMS has no native way to
// capture the bespoke 7-category taxonomy `feedback-submit` below logs —
// an edit event would only tell us THAT an article changed, not WHY. Left as a possible future
// enhancement (e.g. a trigger to prompt for feedback), not abandoned,
// just not the capture mechanism itself.
program
  .command('feedback-watch')
  .description('Watch the blog for editor feedback (P5-1).')
  .allowUnknownOption()
  .action(() => notImplementedYet('feedback-watch', 'EQ-CE-15'));

// Register the common flag set on all subcommands so they accept the
// unified 18-flag surface (per EQ-CE-CLI-1 AC bullet 3). The personas
// subcommand's flags are registered via the lifecycle wrapper; the stub
// subcommands use .allowUnknownOption() so they accept the flags without
// erroring before exiting with code 4 (per AC bullet 10: upstream rejection).
// The ship-only flags (--category/--slug/--published-at/
// --featured-image-url/--tag-uuids/--payload-override) are registered on
// the ship and ship-folder subcommands only — both write through the
// shared shipSavedDraft, which is what reads them (the old dashboard
// relay used to pass --tag-uuids/--payload-override to both). They
// are meaningless everywhere else; registering them globally polluted
// every subcommand's --help and silently accepted them on non-ship
// commands.
(program.commands as Command[]).forEach((cmd: Command) => {
  // Stub commands already have allowUnknownOption(); just attach the flags.
  registerCommonFlags(cmd);
  if (cmd.name() === 'ship' || cmd.name() === 'ship-folder') {
    registerShipFlags(cmd);
  }
});

// ---- eq-ce logs (real, operator tool) ----
// Registered after the common-flag loop, so it gets
// only its own flag set instead of the full unified surface (--site
// etc. are meaningless here).
program
  .command('logs')
  .description('List past run records (~/.eq-ce/runs/*.log).')
  .option('--limit <n>', 'Max number of runs to show', '20')
  .option('--subcommand <name>', 'Filter to one subcommand (personas, draft, ...)')
  .option('--json', 'Print machine-readable JSON', false)
  .option('--out <path>', 'Write output to a file instead of stdout')
  .option('--workspace <path>', 'Override the run-log directory (default: ~/.eq-ce/runs)')
  .action(logsAction());

// ---- eq-ce client-set / client-list (operator provisioning) ----
// Registered after the common-flag loop: own flags only. Bypasses the
// org:admin GraphQL mutation for first-time setup; see client.command.ts.
program
  .command('client-set <clientKey>')
  .description('Create or update an EQ client (Cerberus org + Calliope blog) directly in the database.')
  .option('--tenant <orgId>', 'Cerberus organization id (required when creating)')
  .option('--blog <uuid>', 'Calliope blog id (required when creating)')
  .option('--domain <host>', 'Public domain of the blog, e.g. wideangle.example.com (required when creating)')
  .option('--cerberus-app-id <id>', `Cerberus app EQ writes as (secret read from ${CLIENT_APP_SECRET_ENV})`)
  .action(clientSetAction());

program
  .command('client-list')
  .description('List configured EQ clients (secrets are never shown).')
  .action(clientListAction());

// ---- eq-ce crawl (author-corpus crawler) ----
// Thin wrapper that spawns scripts/crawl-author-corpus.mjs. The crawler is
// a standalone .mjs script (needs dist/ built; it requires compiled modules
// from dist/), so instead of re-implementing its arg surface here we forward
// our flags verbatim. This is the command the dashboard's "Crawl Author
// Corpus" tile invokes via /api/cli-stream. Own flag set, like logs.
program
  .command('crawl')
  .description('Crawl an external author archive into a writer corpus (~/.eq-ce/corpus/<blogUuid>/<slug>.json).')
  .requiredOption('--author-url <url>', 'Author archive page URL, e.g. https://site.com/author/someone/')
  .option('--max-articles <n>', 'Cap on article pages to extract (default 20)')
  .option('--max-archive-pages <n>', 'Cap on archive pages to walk (default 8)')
  .option('--delay-ms <ms>', 'Polite delay between fetches (default 1500)')
  .option('--site-uuid <uuid>', 'Target site uuid (default: EQ_CE_SITE_UUID env)')
  .option('--blog-uuid <uuid>', 'Target blog id — the corpus bucket (default: CALLIOPE_BLOG_ID env; EQ_CE_BLOG_UUID is a legacy override)')
  .option('--writer-slug <slug>', 'Target author slug — the corpus key (default: source slug)')
  .option('--writer-name <name>', 'Target author display name — overrides the source-site byline (default: extracted byline)')
  .option('--author-uuid <uuid>', 'Target author uuid (default: EQ_CE_AUTHOR_UUID env)')
  .option('--workspace <path>', 'Override the .eq-ce directory (default: ~/.eq-ce)')
  .action((rawFlags: Record<string, unknown>) => {
    const scriptPath = join(__dirname, '..', '..', 'scripts', 'crawl-author-corpus.mjs');
    const passthrough: [string, string][] = [
      ['max-articles', 'maxArticles'],
      ['max-archive-pages', 'maxArchivePages'],
      ['delay-ms', 'delayMs'],
      ['site-uuid', 'siteUuid'],
      ['blog-uuid', 'blogUuid'],
      ['writer-slug', 'writerSlug'],
      ['writer-name', 'writerName'],
      ['author-uuid', 'authorUuid'],
      ['workspace', 'workspace'],
    ];
    const childArgs = ['--author-url', rawFlags['authorUrl'] as string];
    for (const [flag, key] of passthrough) {
      const value = rawFlags[key];
      if (typeof value === 'string') childArgs.push(`--${flag}`, value);
    }
    const child = spawn(process.execPath, [scriptPath, ...childArgs], { stdio: 'inherit' });
    child.on('error', (e: Error) => {
      console.error(`crawl: failed to start ${scriptPath}: ${e.message}`);
      process.exit(1);
    });
    child.on('close', (code: number | null) => {
      process.exit(code ?? 1);
    });
  });

// ---- eq-ce feedback-submit (real, P5 / EQ-CE-16) ----
// Own flag set, not the unified surface — same reasoning as logs.
program
  .command('feedback-submit')
  .description('Log one editor review of a shipped draft — 7 structured categories + pass-the-voice verdict (P5).')
  .requiredOption('--draft-uuid <uuid>', 'The Calliope article id this feedback is about')
  .requiredOption('--writer <slug>', 'Writer slug the draft was written as')
  .requiredOption('--voice-verdict <pass|fail>', 'Does this draft sound like the assigned writer')
  .option('--categories <list>', feedbackCategoriesHelp())
  .option('--note <text>', 'Free-text comment')
  .option('--reviewer <name>', 'Defaults to the local OS username')
  .option('--blog-uuid <id>', 'The Calliope blog the writer belongs to (default: CALLIOPE_BLOG_ID)')
  .option('--json', 'Print machine-readable JSON', false)
  .action(async (rawFlags: Record<string, unknown>) => {
    await feedbackSubmitAction({
      blogUuid: rawFlags['blogUuid'] as string | undefined,
      draftUuid: rawFlags['draftUuid'] as string,
      writer: rawFlags['writer'] as string,
      voiceVerdict: rawFlags['voiceVerdict'] as string,
      categories: rawFlags['categories'] as string | undefined,
      note: rawFlags['note'] as string | undefined,
      reviewer: rawFlags['reviewer'] as string | undefined,
      json: Boolean(rawFlags['json']),
    });
  });

// ---- eq-ce feedback (real, P5 / EQ-CE-16) ----
program
  .command('feedback')
  .description("Query a writer's aggregated editor feedback (P5).")
  .requiredOption('--writer <slug>', 'Writer slug to summarize feedback for')
  .option('--blog-uuid <id>', 'The Calliope blog the writer belongs to (default: CALLIOPE_BLOG_ID)')
  .option('--json', 'Print machine-readable JSON', false)
  .action(async (rawFlags: Record<string, unknown>) => {
    await feedbackAction({
      blogUuid: rawFlags['blogUuid'] as string | undefined,
      writer: rawFlags['writer'] as string,
      json: Boolean(rawFlags['json']),
    });
  });

// Commander 4.x does NOT error on an unrecognized subcommand by
// default — without this listener, an unknown subcommand (or any typo) on a
// branch where it isn't registered silently does nothing and exits 0,
// giving no indication anything was wrong. Found live 2026-08-11.
program.on('command:*', (operands: string[]) => {
  console.error(
    `error: unknown command '${operands[0]}'. Run 'eq-ce --help' to see available commands.`,
  );
  process.exit(1);
});

program.parseAsync(process.argv).catch((e: Error) => {
  console.error(`fatal: ${e.message}`);
  process.exit(1);
});
