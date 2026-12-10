import { Module } from '@nestjs/common';
import { SubmitEditorFeedbackUseCase } from './application/use-cases/submit-editor-feedback.use-case';
import { GetWriterFeedbackSummaryUseCase } from './application/use-cases/get-writer-feedback-summary.use-case';
import { FeedbackResolver } from './presentation/feedback.resolver';

/**
 * P5 / EQ-CE-16: structured editor feedback capture + per-writer
 * aggregation. File-based (~/.eq-ce/feedback/) rather than a DB table —
 * EQ has no database; everything persists to JSON under ~/.eq-ce/.
 *
 * Deliberately its own capture mechanism rather than EQ-CE-15's
 * originally-scoped "watch the CMS for post edits" — a generic CMS has no
 * native way to capture this bespoke 7-category taxonomy, so an edit event
 * would only tell us THAT an article changed, not WHY. Edit-watching
 * remains a possible future enhancement (e.g. as a trigger to prompt for
 * feedback), not the capture mechanism itself.
 */
@Module({
  providers: [SubmitEditorFeedbackUseCase, GetWriterFeedbackSummaryUseCase, FeedbackResolver],
  exports: [SubmitEditorFeedbackUseCase, GetWriterFeedbackSummaryUseCase],
})
export class FeedbackModule {}
