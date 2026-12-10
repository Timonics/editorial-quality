import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { FEEDBACK_CATEGORIES, isFeedbackCategory, type EditorFeedback, type FeedbackCategory } from '../../domain/editor-feedback';
import { appendEditorFeedback } from '../../infrastructure/file-editor-feedback.store';

export interface SubmitEditorFeedbackInput {
  /** The Calliope blog the writer belongs to (resolved from a tenant-checked client, or CALLIOPE_BLOG_ID in the CLI). */
  blogId: string;
  draftUuid: string;
  writerSlug: string;
  flaggedCategories: string[];
  /** string, not VoiceVerdict — this is unvalidated external input (CLI/GraphQL), same as flaggedCategories below. */
  voiceVerdict: string;
  note?: string;
  reviewer?: string;
}

@Injectable()
export class SubmitEditorFeedbackUseCase {
  async execute(input: SubmitEditorFeedbackInput): Promise<EditorFeedback> {
    if (!input.blogId) throw new Error('blogId is required');
    if (!input.draftUuid) throw new Error('draftUuid is required');
    if (!input.writerSlug) throw new Error('writerSlug is required');
    if (input.voiceVerdict !== 'pass' && input.voiceVerdict !== 'fail') {
      throw new Error(`voiceVerdict must be "pass" or "fail", got "${input.voiceVerdict}"`);
    }

    const invalid = input.flaggedCategories.filter((c) => !isFeedbackCategory(c));
    if (invalid.length > 0) {
      throw new Error(
        `Unknown feedback categor${invalid.length === 1 ? 'y' : 'ies'}: ${invalid.join(', ')}. ` +
          `Valid categories: ${FEEDBACK_CATEGORIES.join(', ')}`,
      );
    }

    const feedback: EditorFeedback = {
      id: randomUUID(),
      blogId: input.blogId,
      draftUuid: input.draftUuid,
      writerSlug: input.writerSlug,
      flaggedCategories: input.flaggedCategories as FeedbackCategory[],
      voiceVerdict: input.voiceVerdict,
      note: input.note,
      reviewer: input.reviewer,
      submittedAt: new Date().toISOString(),
    };

    await appendEditorFeedback(feedback);
    return feedback;
  }
}
