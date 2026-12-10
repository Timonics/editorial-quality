/**
 * Ship manifest — the operator's per-article review artifact and re-ship
 * source. Every terminal draft-job transition (COMPLETED and FAILED) writes
 * one markdown file to `<workspace>/ship/<jobId>.md`:
 *
 *   - COMPLETED: YAML frontmatter (identity, SEO fields, tags, the EQ /
 *     voice-match / plagiarism verdicts, sources, token usage, and
 *     ship-to-blog placeholders the operator fills at ship time) followed
 *     by the full article body. Review one file instead of dashboard JSON;
 *     re-ship byte-identical without re-drafting.
 *   - FAILED: frontmatter only (status, errorMessage, request context) —
 *     an audit trail of failed attempts. No body was produced, so none is
 *     fabricated.
 *
 * The serializer is dependency-free (hand-rolled minimal YAML emission —
 * frontmatter values are simple scalars/inline lists/maps; no yaml package).
 * `buildShipManifest` is pure; `writeShipManifest` is the only I/O. The
 * workspace convention mirrors the other file stores (crawler-corpus.ts,
 * run-logger.ts): default `~/.eq-ce/ship`, injectable dir for tests.
 *
 * A manifest write failure must NEVER fail the draft job — the caller
 * (DraftArticleUseCase) wraps the write in try/catch and only logs.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';
import type { DraftJob } from '../infrastructure/draft-job.store';

export const SHIP_MANIFEST_HOME = join(homedir(), '.eq-ce', 'ship');

/**
 * Minimal YAML scalar emission for the frontmatter values this manifest
 * uses. Plain form only for unambiguous scalars (start alphanumeric, no
 * ': ' / trailing ':' / '#' / newline, no leading/trailing whitespace) —
 * note URLs stay plain because '://' has no space after the colon.
 * Everything else gets JSON double-quoted form, which is valid YAML.
 * Conservative on purpose: a quoted value that didn't need quoting is
 * harmless, a plain value that YAML misreads is a corrupt manifest.
 */
function yamlScalar(value: string): string {
  if (
    value.length > 0 &&
    value === value.trim() &&
    /^[A-Za-z0-9]/.test(value) &&
    !/:\s/.test(value) &&
    !value.endsWith(':') &&
    !/[#\n]/.test(value)
  ) {
    return value;
  }
  return JSON.stringify(value);
}

function yamlValue(value: string | null): string {
  return value === null ? 'null' : yamlScalar(value);
}

function yamlNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? 'null' : String(value);
}

/** Inline-flow string list. Empty list renders as `[]`. */
function yamlStringList(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return `[${values.map((v) => yamlScalar(v)).join(', ')}]`;
}

export function buildShipManifest(job: DraftJob, writtenAt: string = new Date().toISOString()): string {
  const lines: string[] = ['---'];
  const put = (key: string, rendered: string): void => {
    lines.push(`${key}: ${rendered}`);
  };

  put('jobId', yamlValue(job.jobId));
  put('status', yamlValue(job.status));

  if (job.status === DraftJobStatus.COMPLETED && job.body) {
    put('title', yamlValue(job.title));
    put('excerpt', yamlValue(job.excerpt));
    put('metaDescription', yamlValue(job.metadata?.metaDescription ?? null));
    put('tags', yamlStringList(job.metadata?.tags ?? []));
    put('writerSlug', yamlValue(job.writerSlug));
    put('site', yamlValue(job.site));
    // Folded to a single line: the original topic string may be a
    // multi-paragraph brief, which has no business inside a YAML scalar.
    put('topic', yamlValue(job.topic === null ? null : job.topic.replace(/\s+/g, ' ').trim()));
    put('rewriteCount', String(job.rewriteCount));
    put('eqScore', yamlNumber(job.score?.overallScore));
    put(
      'eqCategories',
      job.score
        ? `{ ${Object.entries(job.score.categoryScores)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')} }`
        : 'null',
    );
    put(
      'voiceMatch',
      job.voiceMatch
        ? `{ similarity: ${job.voiceMatch.similarity}, driftStatus: ${yamlScalar(job.voiceMatch.driftStatus)} }`
        : 'null',
    );
    put(
      'plagiarism',
      job.plagiarism ? `{ passed: ${job.plagiarism.passed}, spans: ${job.plagiarism.spans} }` : 'null',
    );
    // Batch B4: ship-stopper holds, so the ship-folder path (which re-reads
    // this file at ship time) can refuse held drafts. Files written before
    // B4 lack this line and parse to no holds.
    put('holds', yamlStringList(job.holds));
    if (job.sources.length === 0) {
      put('sources', '[]');
    } else {
      put('sources', '');
      for (const url of job.sources) lines.push(`  - ${yamlScalar(url)}`);
    }
    put('warning', yamlValue(job.warning));
    put('usage', `{ inputTokens: ${job.usage.inputTokens}, outputTokens: ${job.usage.outputTokens} }`);
    put('draftedAt', yamlScalar(writtenAt));
    put('shipToBlog', '{ categoryId: null, slug: null, coverImageUrl: null }');
    lines.push('---', '');

    // The article itself, after the frontmatter — one H1 (folded to a
    // single line; a headline never contains a newline) then the body.
    const heading = (job.title ?? '(untitled)').replace(/\s+/g, ' ').trim();
    lines.push(`# ${heading}`, '', job.body, '');
  } else {
    // FAILED (or any non-terminal-shaped job the hook never produces):
    // frontmatter only — errorMessage and request context are the whole
    // audit trail. Honest nulls, no fabricated content.
    put('errorMessage', yamlValue(job.errorMessage));
    put('writerSlug', yamlValue(job.writerSlug));
    put('site', yamlValue(job.site));
    put('topic', yamlValue(job.topic === null ? null : job.topic.replace(/\s+/g, ' ').trim()));
    put('usage', `{ inputTokens: ${job.usage.inputTokens}, outputTokens: ${job.usage.outputTokens} }`);
    put('draftedAt', yamlScalar(writtenAt));
    lines.push('---', '');
  }

  return lines.join('\n');
}

/** Write the manifest for a terminal job. Returns the file path. */
export async function writeShipManifest(job: DraftJob, dir: string = SHIP_MANIFEST_HOME): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${job.jobId}.md`);
  await writeFile(path, buildShipManifest(job), 'utf8');
  return path;
}
