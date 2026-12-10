/**
 * eq-ce score — times a real EQ-scoring pass (15 operator-visible mechanical metrics + 1 internal cv signal +
 * 1 combined LLM-judge call) against a previously-saved draft, in
 * isolation from drafting/web-search. Answers EQ-CE-13/P4's own "does
 * EQ scoring run a full pass in under 30 seconds" bar directly — every
 * other live measurement we have times the WHOLE pipeline (persona +
 * real web search + drafting + scoring + rewrites), which will always
 * take minutes regardless of how fast scoring itself is. This isolates
 * just the scoring step, and is repeatable by anyone (e.g. Biyi) against
 * any saved draft — not a one-off number to just take on faith.
 */
import { readFileSync } from 'fs';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonFlags, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import { LoggingModule } from '../logging/logging.module';
import { ScoringModule } from '../scoring/scoring.module';
import { SCORING_PORT, type ArticleScore, type ScoringPort } from '../scoring/domain/ports/scoring.port';

/** LoggingModule isn't part of ScoringModule's own import graph — AppModule provides it normally; this stands in for that when booting ScoringModule on its own. */
@Module({ imports: [LoggingModule, ScoringModule] })
class ScoreCliModule {}

interface SavedDraftFile {
  title?: string;
  excerpt?: string;
  body?: string;
  metadata?: { metaDescription: string; tags: string[] };
  sources?: string[];
}

interface ScoreCommandResult {
  score: ArticleScore;
  wallClockMs: number;
  underThirtySeconds: boolean;
}

const THIRTY_SECONDS_MS = 30_000;

async function scoreAction(flags: CommonFlags): Promise<ScoreCommandResult> {
  if (!flags.draft) {
    throw new Error(
      '--draft <path> is required (a JSON file with at least title/excerpt/body/metadata — e.g. from `eq-ce draft --out ... --json`)',
    );
  }

  let saved: SavedDraftFile;
  try {
    saved = JSON.parse(readFileSync(flags.draft, 'utf-8')) as SavedDraftFile;
  } catch (e) {
    throw new Error(`Failed to read/parse "${flags.draft}" as JSON: ${(e as Error).message}`, { cause: e });
  }
  if (!saved.title || !saved.body || !saved.metadata) {
    throw new Error(`"${flags.draft}" is missing title/body/metadata — not a scorable draft.`);
  }

  const appContext = await NestFactory.createApplicationContext(ScoreCliModule, { logger: false });
  try {
    const scoring = appContext.get<ScoringPort>(SCORING_PORT);
    const t0 = Date.now();
    const score = await scoring.scoreArticle({
      title: saved.title,
      excerpt: saved.excerpt ?? '',
      body: saved.body,
      metadata: saved.metadata,
      sources: saved.sources ?? [],
    });
    const wallClockMs = Date.now() - t0;

    return { score, wallClockMs, underThirtySeconds: wallClockMs < THIRTY_SECONDS_MS };
  } finally {
    await appContext.close();
  }
}

export function scoreLifecycle() {
  return withRunLifecycle(
    'score',
    new RunLogger(),
    scoreAction,
    (result: unknown) => {
      const r = result as ScoreCommandResult;
      return [
        `EQ score: overall=${r.score.overallScore.toFixed(1)}/100`,
        `  categories: ${Object.entries(r.score.categoryScores)
          .map(([k, v]) => `${k}=${v.toFixed(1)}`)
          .join(' ')}`,
        `  wall-clock: ${r.wallClockMs}ms (${(r.wallClockMs / 1000).toFixed(2)}s) — real, single scoring pass only (mechanical metrics + 1 LLM-judge call), NOT including drafting/web-search`,
        `  30-second bar (EQ-CE-13/P4): ${r.underThirtySeconds ? 'UNDER — pass' : 'OVER — fail'}`,
      ].join('\n');
    },
  );
}
