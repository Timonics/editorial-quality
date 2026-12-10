/**
 * eq-ce ship — P4 / ZIN-5204: writes a finished draft into Calliope as a
 * real post (a draft by default; published when the operator passes
 * --publish) and reads it back to verify the write landed correctly.
 * Reads a JSON file previously saved via `eq-ce draft --out <file> --json`
 * (reuses that file's own writerSlug/title/excerpt/body/metadata — no
 * need to repeat them).
 *
 * Deliberately a separate, explicit CLI invocation rather than
 * something `eq-ce draft` does automatically on completion: a
 * COMPLETED draft only means it cleared the EQ threshold, not that a
 * human has actually looked at it — shipping is a deliberate hand-off
 * decision, not a side effect of drafting.
 */
import { readFileSync } from 'fs';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonFlags, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import { LoggingModule } from '../logging/logging.module';
import { PublishingModule } from '../publishing/publishing.module';
import { PublishDraftUseCase, type PublishDraftResult } from '../publishing/application/use-cases/publish-draft.use-case';
import { findBlockingHolds } from '../publishing/domain/ship-blocking-holds';

/** LoggingModule isn't part of PublishingModule's own import graph — AppModule provides it normally; this stands in for that when booting PublishingModule on its own. */
@Module({ imports: [LoggingModule, PublishingModule] })
class ShipCliModule {}

interface SavedDraftFile {
  writerSlug?: string;
  status?: string;
  title?: string;
  excerpt?: string;
  body?: string;
  metadata?: { metaDescription: string; tags: string[] };
  /**
   * Ship-stopper holds from the draft job record (batch B4). Files saved
   * via `eq-ce draft --out --json` before B4 lack this field — the gate
   * then cannot see them, and manual review is the only guard for those.
   */
  holds?: string[];
}

/**
 * Batch B4 CLI-level refusal: a saved draft carrying a ship-stopper hold
 * never boots the Nest context or touches Calliope. Exported for the specs;
 * withRunLifecycle turns the throw into a non-zero exit.
 */
export function assertNoBlockingHolds(saved: SavedDraftFile, sourceLabel: string): void {
  const blockingHolds = findBlockingHolds(saved.holds);
  if (blockingHolds.length > 0) {
    throw new Error(
      `"${sourceLabel}" is held (${blockingHolds.join(', ')}): the drafting pipeline flagged a ship-stopper ` +
        'issue. Refusing to ship. Fix the draft and re-run the pipeline (or clear the hold deliberately after ' +
        'manual review), then ship again.',
    );
  }
}

/**
 * Shared ship execution for `eq-ce ship` (JSON SavedDraftFile) and
 * `eq-ce ship-folder` (parsed ~/.eq-ce/ship/<jobId>.md): validates the
 * COMPLETED gate + required fields, then runs the publish use case. The
 * caller owns input acquisition; this owns the actual write.
 */
export async function shipSavedDraft(
  saved: SavedDraftFile,
  sourceLabel: string,
  flags: CommonFlags,
  logger: RunLogger,
): Promise<PublishDraftResult> {
  // Batch B4: refuse held drafts before anything else (including the
  // COMPLETED/status checks below and the Nest boot).
  assertNoBlockingHolds(saved, sourceLabel);
  if (saved.status !== 'COMPLETED') {
    throw new Error(`"${sourceLabel}" has status "${saved.status ?? 'unknown'}", not COMPLETED — nothing to publish.`);
  }
  if (!saved.writerSlug || !saved.title || !saved.body || !saved.metadata) {
    throw new Error(`"${sourceLabel}" is missing writerSlug/title/body/metadata — is this really a finished, reviewed draft?`);
  }

  const categoryId = flags.category?.trim() || undefined;
  if (!categoryId) {
    process.stderr.write(
      'warning: no --category given — this article will be uncategorized. Category ids are available via the ' +
        "blogCategories GraphQL query or the dashboard's ship form.\n",
    );
  }
  const tagIds = flags.tagIds
    ? flags.tagIds.split(',').map((t) => t.trim()).filter(Boolean)
    : undefined;
  const coverImage = flags.coverImageUrl
    ? {
        url: flags.coverImageUrl,
        alt: flags.coverImageAlt,
        caption: flags.coverImageCaption,
        credit: flags.coverImageCredit,
        width: flags.coverImageWidth,
        height: flags.coverImageHeight,
      }
    : undefined;

  // Operator-edited raw payload (the ship dialog's "Raw payload" view): the
  // exact Calliope create-article body. Parsed here so a malformed file fails
  // before the Nest context boots; the use case validates its fields
  // (parseArticlePayloadOverride) and its status against --publish.
  let payloadOverride: unknown;
  if (flags.payloadOverride) {
    try {
      payloadOverride = JSON.parse(readFileSync(flags.payloadOverride, 'utf-8'));
    } catch (e) {
      throw new Error(
        `Failed to read/parse payload override "${flags.payloadOverride}" as JSON: ${(e as Error).message}`,
        { cause: e },
      );
    }
  }

  const appContext = await NestFactory.createApplicationContext(ShipCliModule, { logger: false });
  try {
    const useCase = appContext.get(PublishDraftUseCase);
    const t0 = Date.now();
    const result = await useCase.execute({
      writerSlug: saved.writerSlug,
      title: saved.title,
      excerpt: saved.excerpt ?? '',
      body: saved.body,
      metadata: saved.metadata,
      holds: saved.holds,
      categoryId,
      slug: flags.slug,
      coverImage,
      tagIds,
      payloadOverride,
      // Explicit opt-in: --publish ships as PUBLISHED; omitting it leaves a DRAFT.
      publish: flags.publish,
      // --blog-uuid wins; else --client-key's blog; else CALLIOPE_BLOG_ID.
      blogUuid: flags.blogUuid,
      clientKey: flags.clientKey,
    });
    logger.recordStep('ship_to_calliope', Date.now() - t0);
    logger.recordApiCall();

    if (!result.readBackMatched) {
      const err = new Error(`Shipped to Calliope (article ${result.articleId}) but read-back verification found real mismatches: ${result.mismatches.join('; ')}`);
      (err as Error & { code?: number }).code = 4;
      throw err;
    }

    return result;
  } finally {
    await appContext.close();
  }
}

export function formatShipResult(r: PublishDraftResult): string {
  return [
    `Shipped to Calliope — article: ${r.articleId} (requested: ${r.requestedPublished ? 'PUBLISHED' : 'DRAFT'})`,
    r.readBackMatched
      ? '  read-back verification: PASSED (title/excerpt/content/category/tags/status all match)'
      : `  read-back verification: FAILED — ${r.mismatches.join('; ')}`,
  ].join('\n');
}

async function shipAction(flags: CommonFlags, logger: RunLogger): Promise<PublishDraftResult> {
  if (!flags.draft) {
    throw new Error('--draft <path> is required (a JSON file previously saved via `eq-ce draft --out <file> --json`)');
  }

  let saved: SavedDraftFile;
  try {
    saved = JSON.parse(readFileSync(flags.draft, 'utf-8')) as SavedDraftFile;
  } catch (e) {
    throw new Error(`Failed to read/parse "${flags.draft}" as JSON: ${(e as Error).message}`, { cause: e });
  }

  return shipSavedDraft(saved, flags.draft, flags, logger);
}

export function shipLifecycle() {
  return withRunLifecycle(
    'ship',
    new RunLogger(),
    shipAction,
    (result: unknown) => formatShipResult(result as PublishDraftResult),
  );
}
