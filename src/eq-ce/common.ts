/* eslint-disable no-console */
import { Command } from 'commander';
import { writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { RunLogger } from './run-logger';
import { Spinner } from './spinner';

/**
 * Unified flag shape for all eq-ce subcommands.
 *
 * The EQ-CE-CLI-1 flag set (ZIN-5625 AC bullet 9).
 */
export interface CommonFlags {
  site: string;
  writer?: string;
  topic?: string;
  since: string;
  until?: string;
  days?: number;
  draft?: string;
  postUrl?: string;
  out?: string;
  model?: string;
  threshold: number;
  maxRewrites: number;
  maxBudget?: number;
  dryRun: boolean;
  json: boolean;
  workspace?: string;
  /** ship only: a Calliope category id. Omit for an uncategorized article. */
  category?: string;
  /** ship only: URL slug (one segment, e.g. "gta-6-preload-guide"). Omit and Calliope derives one from the title. */
  slug?: string;
  /** ship only: http(s) URL of the cover image. Omit for no cover image. */
  coverImageUrl?: string;
  /** ship only: cover image alt text (required to publish). */
  coverImageAlt?: string;
  /** ship only: cover image caption. */
  coverImageCaption?: string;
  /** ship only: cover image credit (photographer/agency). */
  coverImageCredit?: string;
  /** ship only: cover image width in pixels (required to publish). */
  coverImageWidth?: number;
  /** ship only: cover image height in pixels (required to publish). */
  coverImageHeight?: number;
  /** ship only: comma-separated Calliope tag ids. When given, they replace the draft's tag names. */
  tagIds?: string;
  /** ship only: path to a JSON file with the exact Calliope create-article body — shipped after the holds/COMPLETED gates. */
  payloadOverride?: string;
  /** ship only: publish immediately (status PUBLISHED; needs a complete cover image) instead of leaving a DRAFT. Explicit opt-in. */
  publish?: boolean;
  /**
   * ship only: the Calliope blog to write to. Absent falls back to the
   * --client-key's blog, then CALLIOPE_BLOG_ID. Logged unredacted to the run
   * log (~/.eq-ce/runs/*.log) — it is a routing identifier, not a credential.
   */
  blogUuid?: string;
  /** ship only: client key (see setClientConfig) whose blog is written to when --blog-uuid is not given. */
  clientKey?: string;
  /** ship-folder only: the positional <jobId> argument (file name in the ship folder). */
  jobId?: string;
  /** ship-folder only: override the ship folder (default: ~/.eq-ce/ship). */
  shipDir?: string;
}

/**
 * Register the unified flag surface (the original 18 from the
 * EQ-CE-CLI-1 AC) on a Commander Command. The site flag is required;
 * everything else has a default. Help text includes type + default.
 *
 * Ship-only flags (--category, --slug, the --cover-image flags, --tag-ids,
 * --payload-override, --publish) are NOT registered here — they only
 * make sense for the `ship`/`ship-folder` subcommands (both write through
 * shipSavedDraft), so they live in registerShipFlags below and cli.ts
 * applies them to those two commands only. Registering them on every
 * subcommand (the pre-review behaviour) polluted every command's --help
 * with write options and silently accepted them where they were parsed
 * and then dropped.
 */
export function registerCommonFlags(cmd: Command): Command {
  return cmd
    // --site is validated per command by each action handler, not by
    // withRunLifecycle — see comment there.
    .option('--site <site>', 'Site identifier (e.g. "example.com" or "sc-domain:example.com")')
    .option('--writer <writer>', 'Writer name (required for draft, personas, feedback)')
    .option('--topic <topic>', 'Topic string (required for draft)')
    .option('--since <since>', 'ISO date or "Nd" (e.g. "90d")', '90d')
    .option('--until <until>', 'ISO date (e.g. "2026-08-05")')
    .option('--days <days>', 'Alias for since as integer days', (v: string) => parseInt(v, 10))
    .option('--draft <path>', 'Path to a draft file (required for ship, score)')
    .option('--post-url <url>', 'Article URL (required for verify)')
    .option('--out <path>', 'Output path (default: stdout)')
    .option('--model <model>', 'LLM model to use (default: PoC-day-3 baseline)')
    .option('--threshold <n>', 'EQ critic-loop threshold (default: 0.80)', (v: string) => parseFloat(v), '0.80')
    .option('--max-rewrites <n>', 'EQ critic-loop max rewrites (default: 3)', (v: string) => parseInt(v, 10), '3')
    .option('--max-budget <usd>', 'Cost cap for this run (LLM + API calls)', (v: string) => parseFloat(v))
    .option('--dry-run', 'Print what would happen without making LLM / scoring / write calls', false)
    .option('--json', 'Print machine-readable JSON to stdout in addition to human summary', false)
    .option('--workspace <path>', 'Override the run-log directory (default: ~/.eq-ce/runs)');
}

/**
 * Register the ship-only flag surface on a Commander Command. These flags
 * map onto Calliope's create-article fields, so they only make sense on the
 * `ship` and `ship-folder` subcommands — both write through the shared
 * shipSavedDraft. cli.ts calls this for those two commands only, after the
 * blanket registerCommonFlags pass over all subcommands.
 */
export function registerShipFlags(cmd: Command): Command {
  const int = (v: string): number => parseInt(v, 10);
  return cmd
    .option('--category <id>', 'ship only: a Calliope category id — omit for an uncategorized article')
    .option('--slug <slug>', 'ship only: URL slug (one segment) — omit and Calliope derives one from the title')
    .option('--cover-image-url <url>', 'ship only: http(s) URL of the cover image — omit for none')
    .option('--cover-image-alt <text>', 'ship only: cover image alt text (required to --publish)')
    .option('--cover-image-caption <text>', 'ship only: cover image caption')
    .option('--cover-image-credit <text>', 'ship only: cover image credit (photographer/agency)')
    .option('--cover-image-width <px>', 'ship only: cover image width in pixels (required to --publish)', int)
    .option('--cover-image-height <px>', 'ship only: cover image height in pixels (required to --publish)', int)
    .option('--tag-ids <ids>', "ship only: comma-separated Calliope tag ids — replaces the draft's tag names")
    .option('--payload-override <path>', 'ship only: path to a JSON file with the exact Calliope create-article body — shipped after the holds/COMPLETED gates')
    .option('--publish', 'ship only: publish immediately (status PUBLISHED; needs a complete cover image) — explicit opt-in, omit for a DRAFT')
    .option('--blog-uuid <id>', 'ship only: the Calliope blog to write to — absent falls back to --client-key\'s blog, then CALLIOPE_BLOG_ID')
    .option('--client-key <key>', 'ship only: client name (see setClientConfig) whose blog is written to when --blog-uuid is not given');
}

/**
 * Redact keys that read as credential-shaped before a flags object is
 * persisted to the run log (~/.eq-ce/runs/*.log, plaintext). No current
 * flag is a credential, but this guards against a future flag (e.g.
 * --api-key, --token) silently leaking its value to disk.
 */
const REDACT_KEY_RE = /token|secret|key|password|credential/i;

function redactFlagsForLogging(flags: Record<string, unknown>): Record<string, unknown> {
  const redacted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flags)) {
    redacted[k] = REDACT_KEY_RE.test(k) ? '[REDACTED]' : v;
  }
  return redacted;
}

/**
 * Wrap a subcommand action with the standard run-logger lifecycle.
 * On success: finalize() writes the JSONL record. On error: fail()
 * captures the error message and writes a failure record.
 */
export function withRunLifecycle(
  subcommand: string,
  logger: RunLogger,
  action: (flags: CommonFlags, logger: RunLogger) => Promise<unknown>,
  humanSummary: (result: unknown, flags: CommonFlags) => string,
): (rawFlags: Record<string, unknown>) => Promise<void> {
  return async (rawFlags: Record<string, unknown>) => {
  // Commander normalizes kebab-case to camelCase in flag values.
  // We re-key back to the CommonFlags shape (which uses camelCase).
  const rawSite = rawFlags['site'];
  const rawSince = rawFlags['since'];
  const rawDays = rawFlags['days'];
  const rawThreshold = rawFlags['threshold'];
  const rawMaxRewrites = rawFlags['maxRewrites'];
  const flags: CommonFlags = {
    site:        typeof rawSite === 'string' ? rawSite : '',
    writer:      rawFlags['writer']      as string  | undefined,
    topic:       rawFlags['topic']       as string  | undefined,
    since:       typeof rawSince === 'string' ? rawSince : '90d',
    until:       rawFlags['until']       as string  | undefined,
    days:        typeof rawDays === 'string' ? parseInt(rawDays, 10) : rawFlags['days'] as number | undefined,
    draft:       rawFlags['draft']       as string  | undefined,
    postUrl:     rawFlags['postUrl']     as string  | undefined,
    out:         rawFlags['out']         as string  | undefined,
    model:       rawFlags['model']       as string  | undefined,
    threshold:   typeof rawThreshold === 'string' ? parseFloat(rawThreshold) : (rawThreshold as number) ?? 0.80,
    maxRewrites: typeof rawMaxRewrites === 'string' ? parseInt(rawMaxRewrites, 10) : (rawMaxRewrites as number) ?? 3,
    maxBudget:   rawFlags['maxBudget']   as number  | undefined,
    dryRun:      Boolean(rawFlags['dryRun']),
    json:        Boolean(rawFlags['json']),
    workspace:   rawFlags['workspace']   as string  | undefined,
    // ship-only: registered by `registerShipFlags`. Every field declared on
    // CommonFlags must be copied here, or the ship command silently never sees it.
    category:    rawFlags['category']    as string | undefined,
    slug:        rawFlags['slug']        as string | undefined,
    coverImageUrl: rawFlags['coverImageUrl'] as string | undefined,
    coverImageAlt: rawFlags['coverImageAlt'] as string | undefined,
    coverImageCaption: rawFlags['coverImageCaption'] as string | undefined,
    coverImageCredit: rawFlags['coverImageCredit'] as string | undefined,
    coverImageWidth: rawFlags['coverImageWidth'] as number | undefined,
    coverImageHeight: rawFlags['coverImageHeight'] as number | undefined,
    tagIds:      rawFlags['tagIds']      as string | undefined,
    payloadOverride: rawFlags['payloadOverride'] as string | undefined,
    // Explicit opt-in: publish immediately instead of leaving a draft.
    publish:     Boolean(rawFlags['publish']),
    // --blog-uuid wins; else --client-key's blog; else CALLIOPE_BLOG_ID (in the use case).
    blogUuid:    rawFlags['blogUuid']    as string | undefined,
    clientKey:   rawFlags['clientKey']   as string | undefined,
    // ship-folder only: the positional <jobId> is merged into rawFlags by
    // shipFolderLifecycle (commander passes it as a separate argument), and
    // --ship-dir arrives as a normal option.
    jobId:       rawFlags['jobId']       as string | undefined,
    shipDir:     rawFlags['shipDir']     as string | undefined,
  };

    // Note: --site is NOT validated here. Not every subcommand needs a
    // site. Each action handler validates --site
    // conditionally based on its own requirements.
    await logger.start(subcommand, redactFlagsForLogging(flags as unknown as Record<string, unknown>), flags.workspace);
    // TTY-gated inside Spinner itself — a no-op on piped/redirected
    // output, so this is safe to always start rather than threading a
    // --quiet-style flag through every command.
    const spinner = new Spinner(`running ${subcommand}...`);
    spinner.start();
    try {
      const result = await action(flags, logger);
      spinner.stop();
      emitOutput(flags, result, humanSummary(result, flags));
      await logger.finalize(flags.workspace);
    } catch (e) {
      spinner.stop();
      const err = e as Error & { code?: number; data?: unknown };
      const code = err.code ?? 1;
      console.error(`error: ${err.message}`);
      // Some upstream-rejection errors (e.g. personas collapse) carry
      // the full result (vectors, distance matrix) on `.data` — without
      // this, --json on a rejection prints nothing but the one-line
      // message, and diagnosing *why* it collapsed requires re-running
      // outside the CLI entirely. Found while validating EQ-CE-10.
      if (flags.json && err.data !== undefined) {
        const content = JSON.stringify(err.data, null, 2) + '\n';
        // --out previously only worked on the success path (emitOutput) —
        // found while investigating a real personas collapse, exactly
        // the scenario where saving the diagnostic data to a file matters.
        if (flags.out) {
          mkdirSync(dirname(flags.out), { recursive: true });
          writeFileSync(flags.out, content, 'utf-8');
          console.error(`written to ${flags.out}`);
        } else {
          process.stdout.write(content);
        }
      }
      await logger.fail(err.message, flags.workspace);
      process.exit(code);
    }
  };
}

/**
 * --writer accepts a display name ("Jordan Blake"), an already-slug form
 * ("jordan-blake") or a Calliope author id. Calliope authors have no slug,
 * so EQ matches on the slugified name — with EXACTLY Calliope's own rule
 * (calliope src/blogging/domain/slug.ts: "O'Brien" -> "obrien"), or a
 * name with punctuation would never match. An author UUID passes through.
 */
export function slugifyWriterName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Emit JSON when --json is set; otherwise a human-readable summary.
 * When --out <path> is set, write the same content to that file
 * instead of stdout (parent directories created as needed), and print
 * a short confirmation to stdout so the operator knows it landed.
 */
export function emitOutput(flags: CommonFlags, payload: unknown, humanSummary: string): void {
  const content = flags.json ? JSON.stringify(payload, null, 2) + '\n' : humanSummary + '\n';
  if (flags.out) {
    mkdirSync(dirname(flags.out), { recursive: true });
    writeFileSync(flags.out, content, 'utf-8');
    process.stdout.write(`written to ${flags.out}\n`);
  } else {
    process.stdout.write(content);
  }
}

/**
 * Stub helper for subcommands that aren't implemented yet.
 * Prints a clear message and exits with code 4 (per AC bullet 10:
 * "Exit codes: 4 = upstream rejection").
 */
export function notImplementedYet(subcommand: string, ticket: string): never {
  console.error(`${subcommand}: not yet implemented. Tracked as ${ticket}.`);
  console.error(`This subcommand will land with the corresponding EQ-CE backend ticket.`);
  process.exit(4);
}
