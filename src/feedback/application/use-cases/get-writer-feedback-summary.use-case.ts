import { Injectable } from '@nestjs/common';
import { FEEDBACK_CATEGORIES, type FeedbackCategory, type WriterFeedbackSummary } from '../../domain/editor-feedback';
import { listEditorFeedback } from '../../infrastructure/file-editor-feedback.store';

const RECENT_NOTES_LIMIT = 5;

@Injectable()
export class GetWriterFeedbackSummaryUseCase {
  async execute(blogId: string, writerSlug: string): Promise<WriterFeedbackSummary> {
    const submissions = await listEditorFeedback(blogId, writerSlug);

    const categoryConcernCounts = Object.fromEntries(FEEDBACK_CATEGORIES.map((c) => [c, 0])) as Record<FeedbackCategory, number>;
    let voicePassCount = 0;
    let voiceFailCount = 0;

    for (const s of submissions) {
      for (const category of s.flaggedCategories) {
        categoryConcernCounts[category] += 1;
      }
      if (s.voiceVerdict === 'pass') voicePassCount += 1;
      else voiceFailCount += 1;
    }

    const recentNotes = submissions
      .filter((s): s is typeof s & { note: string } => Boolean(s.note))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .slice(0, RECENT_NOTES_LIMIT)
      .map((s) => ({ submittedAt: s.submittedAt, note: s.note }));

    return {
      blogId,
      writerSlug,
      totalSubmissions: submissions.length,
      categoryConcernCounts,
      voicePassCount,
      voiceFailCount,
      voicePassRate: submissions.length > 0 ? voicePassCount / submissions.length : null,
      recentNotes,
    };
  }
}
