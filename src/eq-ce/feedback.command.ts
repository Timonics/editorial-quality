/**
 * eq-ce feedback — real implementation of the EQ-CE-16 stub: query a
 * writer's aggregated editor feedback (P5). No app context needed —
 * see feedback-submit.command.ts's header comment for why.
 */
import { GetWriterFeedbackSummaryUseCase } from '../feedback/application/use-cases/get-writer-feedback-summary.use-case';
import type { WriterFeedbackSummary } from '../feedback/domain/editor-feedback';
import { cliBlogId } from './dotenv';

export interface FeedbackQueryFlags {
  blogUuid?: string;
  writer?: string;
  json?: boolean;
}

export async function feedbackAction(flags: FeedbackQueryFlags): Promise<WriterFeedbackSummary> {
  if (!flags.writer) throw new Error('--writer <slug> is required');

  const useCase = new GetWriterFeedbackSummaryUseCase();
  const summary = await useCase.execute(cliBlogId(flags.blogUuid), flags.writer);

  if (flags.json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    process.stdout.write(formatSummary(summary) + '\n');
  }
  return summary;
}

function formatSummary(s: WriterFeedbackSummary): string {
  if (s.totalSubmissions === 0) {
    return `No editor feedback logged yet for ${s.writerSlug}. Use \`eq-ce feedback-submit\` after a review.`;
  }
  const categoryLines = Object.entries(s.categoryConcernCounts)
    .filter(([, count]) => count > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([category, count]) => `    ${category}: ${count}`)
    .join('\n');
  const notesLines = s.recentNotes.map((n) => `    [${n.submittedAt}] ${n.note}`).join('\n');

  return [
    `Editor feedback for ${s.writerSlug} (${s.totalSubmissions} review${s.totalSubmissions === 1 ? '' : 's'}):`,
    `  pass-the-voice: ${s.voicePassCount} pass / ${s.voiceFailCount} fail (${((s.voicePassRate ?? 0) * 100).toFixed(0)}% pass rate)`,
    categoryLines ? `  concerns raised:\n${categoryLines}` : '  concerns raised: (none)',
    s.recentNotes.length ? `  recent notes:\n${notesLines}` : undefined,
  ]
    .filter(Boolean)
    .join('\n');
}
