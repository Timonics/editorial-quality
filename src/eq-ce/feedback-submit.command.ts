/**
 * eq-ce feedback-submit — logs one editor review of a shipped draft
 * (P5 / EQ-CE-16): the 7 structured categories from the AC, plus the
 * separate pass-the-voice verdict. No NestJS app context needed here —
 * unlike draft/calibrate-threshold, SubmitEditorFeedbackUseCase has no
 * injected dependencies (pure file I/O), so direct instantiation is
 * the smallest thing that works.
 */
import { userInfo } from 'os';
import { SubmitEditorFeedbackUseCase } from '../feedback/application/use-cases/submit-editor-feedback.use-case';
import type { EditorFeedback } from '../feedback/domain/editor-feedback';
import { FEEDBACK_CATEGORIES } from '../feedback/domain/editor-feedback';
import { cliBlogId } from './dotenv';

export interface FeedbackSubmitFlags {
  blogUuid?: string;
  draftUuid?: string;
  writer?: string;
  voiceVerdict?: string;
  categories?: string;
  note?: string;
  reviewer?: string;
  json?: boolean;
}

export async function feedbackSubmitAction(flags: FeedbackSubmitFlags): Promise<EditorFeedback> {
  if (!flags.draftUuid) throw new Error('--draft-uuid <uuid> is required (the Calliope article id this feedback is about)');
  if (!flags.writer) throw new Error('--writer <slug> is required');
  if (!flags.voiceVerdict) throw new Error('--voice-verdict <pass|fail> is required');

  const flaggedCategories = flags.categories ? flags.categories.split(',').map((c) => c.trim()).filter(Boolean) : [];

  const useCase = new SubmitEditorFeedbackUseCase();
  const feedback = await useCase.execute({
    blogId: cliBlogId(flags.blogUuid),
    draftUuid: flags.draftUuid,
    writerSlug: flags.writer,
    flaggedCategories,
    voiceVerdict: flags.voiceVerdict,
    note: flags.note,
    reviewer: flags.reviewer ?? userInfo().username,
  });

  if (flags.json) {
    process.stdout.write(JSON.stringify(feedback, null, 2) + '\n');
  } else {
    process.stdout.write(
      [
        `Feedback logged for ${feedback.writerSlug} on draft ${feedback.draftUuid} (${feedback.id})`,
        `  voice verdict: ${feedback.voiceVerdict}`,
        `  flagged categories: ${feedback.flaggedCategories.length ? feedback.flaggedCategories.join(', ') : '(none)'}`,
        feedback.note ? `  note: ${feedback.note}` : undefined,
        `  reviewer: ${feedback.reviewer}`,
      ]
        .filter(Boolean)
        .join('\n') + '\n',
    );
  }
  return feedback;
}

export function feedbackCategoriesHelp(): string {
  return `Comma-separated, from: ${FEEDBACK_CATEGORIES.join(', ')}`;
}
