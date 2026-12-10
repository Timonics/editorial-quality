/**
 * eq-ce draft — run the full drafting pipeline (persona + insights +
 * web-research + LLM + voice-match scoring) end to end from the CLI,
 * and see everything it produced: the article, its real sources, and
 * the quantitative voice-match/drift verdict (EQ-CE-11/12 P1-P3).
 *
 * Unlike insights.command.ts/personas.command.ts, this does NOT
 * duplicate transport clients — the drafting pipeline (LLM adapters,
 * web search, critique/revise, voice-match) is real, non-trivial logic
 * that already exists and is live-verified in src/drafting/. Hand-
 * rewriting a second copy of it for the CLI would be exactly the kind
 * of duplication this codebase has otherwise deliberately avoided.
 * Instead, this boots a NestJS "standalone application context" —
 * DraftingModule + its own dependencies only, no HTTP listener, no
 * separate process — reuses DraftArticleUseCase directly, then closes
 * it. This still satisfies cli.ts's header comment ("without needing a
 * backend service"): nothing has to be already running: this command
 * *is* the whole process, start to finish, same as every other
 * subcommand here.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonFlags, slugifyWriterName, withRunLifecycle } from './common';
import { RunLogger } from './run-logger';
import { isNonIndividualByline } from './writer-corpus';
import { LoggingModule } from '../logging/logging.module';
import { DraftingModule } from '../drafting/drafting.module';
import { DraftArticleUseCase } from '../drafting/application/use-cases/draft-article.use-case';
import type { DraftJob } from '../drafting/infrastructure/draft-job.store';
import { DraftJobStatus } from '../drafting/presentation/graphql/draft-job.type';

/** LoggingModule (nestjs-pino) isn't part of DraftingModule's own import graph — AppModule provides it normally; this stands in for that when booting DraftingModule on its own. */
@Module({ imports: [LoggingModule, DraftingModule] })
class DraftCliModule {}

export interface DraftCommandResult {
  writerSlug: string;
  site: string;
  topic: string;
  status: DraftJobStatus;
  title: string | null;
  excerpt: string | null;
  body: string | null;
  metadata: DraftJob['metadata'];
  sources: string[];
  warning: string | null;
  voiceMatch: DraftJob['voiceMatch'];
  score: DraftJob['score'];
  scoreHistory: DraftJob['scoreHistory'];
  rewriteCount: number;
  usage: DraftJob['usage'];
  errorMessage: string | null;
  /**
   * Ship-stopper holds from the job record (batch B4). Carried in the
   * --out JSON so a later `eq-ce ship --draft <file>` can refuse held
   * drafts at the CLI gate.
   */
  holds: string[];
}

async function draftAction(flags: CommonFlags, logger: RunLogger): Promise<DraftCommandResult> {
  if (!flags.site) {
    throw new Error('--site is required');
  }
  if (!flags.writer) {
    throw new Error('--writer is required');
  }
  if (!flags.topic) {
    throw new Error('--topic is required');
  }

  const writerSlug = slugifyWriterName(flags.writer);
  if (isNonIndividualByline(writerSlug)) {
    throw new Error(`"${writerSlug}" is a known non-individual or non-editorial byline, not an individual writer's voice.`);
  }

  const appContext = await NestFactory.createApplicationContext(DraftCliModule, { logger: false });
  try {
    const useCase = appContext.get(DraftArticleUseCase);
    const t0 = Date.now();
    const job = await useCase.runAndWait(writerSlug, flags.site, flags.topic, flags.maxBudget);
    logger.recordStep('draft_pipeline', Date.now() - t0);
    logger.recordApiCall();

    if (job.status === DraftJobStatus.FAILED) {
      const err = new Error(job.errorMessage ?? 'Draft job failed with no error message.');
      (err as Error & { code?: number }).code = 4;
      throw err;
    }

    return {
      writerSlug,
      site: flags.site,
      topic: flags.topic,
      status: job.status,
      title: job.title,
      excerpt: job.excerpt,
      body: job.body,
      metadata: job.metadata,
      sources: job.sources,
      warning: job.warning,
      voiceMatch: job.voiceMatch,
      score: job.score,
      scoreHistory: job.scoreHistory,
      rewriteCount: job.rewriteCount,
      holds: job.holds,
      usage: job.usage,
      errorMessage: job.errorMessage,
    };
  } finally {
    await appContext.close();
  }
}

export function draftLifecycle() {
  return withRunLifecycle(
    'draft',
    new RunLogger(),
    draftAction,
    (result: unknown, _flags: CommonFlags) => {
      const r = result as DraftCommandResult;
      const vm = r.voiceMatch;
      const voiceMatchLines = vm
        ? [
            `  voice-match: similarity=${vm.similarity.toFixed(3)} drift=${vm.driftStatus}` +
              (vm.distanceSigma !== null ? ` (${vm.distanceSigma.toFixed(2)}sigma)` : ' (insufficient writer history for a sigma verdict)'),
            vm.topDeviations.length > 0 ? '  top deviations from this writer\'s own norm:' : '',
            ...vm.topDeviations.map(
              (d) =>
                `    - ${d.feature}: draft=${d.draftValue.toFixed(3)} writer_avg=${d.writerMean.toFixed(3)}` +
                (d.sigma !== null ? ` (${d.sigma.toFixed(2)}sigma)` : ' (n/a)'),
            ),
          ]
            .filter(Boolean)
            .join('\n')
        : '  voice-match: not computed (job did not complete)';
      const sourcesLines =
        r.sources.length > 0 ? r.sources.map((s) => `    - ${s}`).join('\n') : '    (none — model found nothing worth citing)';
      const metadataLine = r.metadata
        ? `  metadata: tags=[${r.metadata.tags.join(', ')}] metaDescription="${r.metadata.metaDescription}"`
        : '';
      const score = r.score;
      const scoreLines = score
        ? [
            `  EQ score: overall=${score.overallScore.toFixed(1)}/100 (${r.rewriteCount} rewrite${r.rewriteCount === 1 ? '' : 's'})`,
            `    categories: ${Object.entries(score.categoryScores)
              .map(([k, v]) => `${k}=${(v as number).toFixed(1)}`)
              .join(' ')}`,
            ...score.metrics.map((m) => `    - ${m.name}: raw=${m.rawValue.toFixed(3)} score=${m.normalizedScore.toFixed(1)}`),
          ].join('\n')
        : '  EQ score: not computed (job did not complete)';
      const historyLines =
        r.scoreHistory.length > 1
          ? `  score history: ${r.scoreHistory.map((s, i) => `attempt ${i}: ${s.overallScore.toFixed(1)}`).join(' -> ')}`
          : '';
      const usageLine = `  token usage: ${r.usage.inputTokens} input / ${r.usage.outputTokens} output`;
      return [
        `draft for writer=${r.writerSlug} site=${r.site} topic="${r.topic}": ${r.status}`,
        r.warning ? `  warning: ${r.warning}` : '',
        voiceMatchLines,
        scoreLines,
        historyLines,
        usageLine,
        `  sources:`,
        sourcesLines,
        metadataLine,
        '',
        r.title ? `  --- title ---\n${r.title}` : '',
        r.excerpt ? `\n  --- excerpt ---\n${r.excerpt}` : '',
        '\n  --- body ---',
        r.body ?? '(no body — see errorMessage/status above)',
      ]
        .filter((line) => line !== '')
        .join('\n');
    },
  );
}
