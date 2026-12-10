import { GetWriterFeedbackSummaryUseCase } from './get-writer-feedback-summary.use-case';
import * as store from '../../infrastructure/file-editor-feedback.store';
import type { EditorFeedback } from '../../domain/editor-feedback';

const BLOG = '11111111-1111-4111-8111-111111111111';

function fixture(overrides: Partial<EditorFeedback> = {}): EditorFeedback {
  return {
    id: 'id-1',
    blogId: BLOG,
    draftUuid: 'draft-1',
    writerSlug: 'sam-lee',
    flaggedCategories: [],
    voiceVerdict: 'pass',
    submittedAt: '2026-08-19T00:00:00.000Z',
    ...overrides,
  };
}

describe('GetWriterFeedbackSummaryUseCase', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns a zeroed, null-pass-rate summary when there is no feedback yet', async () => {
    jest.spyOn(store, 'listEditorFeedback').mockResolvedValue([]);
    const useCase = new GetWriterFeedbackSummaryUseCase();

    const summary = await useCase.execute(BLOG, 'sam-lee');

    expect(summary.totalSubmissions).toBe(0);
    expect(summary.voicePassRate).toBeNull();
    expect(summary.voicePassCount).toBe(0);
    expect(summary.voiceFailCount).toBe(0);
    expect(Object.values(summary.categoryConcernCounts).every((n) => n === 0)).toBe(true);
    expect(summary.recentNotes).toEqual([]);
  });

  it('counts flagged categories and voice verdicts correctly across multiple submissions', async () => {
    jest.spyOn(store, 'listEditorFeedback').mockResolvedValue([
      fixture({ flaggedCategories: ['tone', 'length'], voiceVerdict: 'pass' }),
      fixture({ id: 'id-2', flaggedCategories: ['tone'], voiceVerdict: 'fail' }),
      fixture({ id: 'id-3', flaggedCategories: [], voiceVerdict: 'pass' }),
    ]);
    const useCase = new GetWriterFeedbackSummaryUseCase();

    const summary = await useCase.execute(BLOG, 'sam-lee');

    expect(summary.totalSubmissions).toBe(3);
    expect(summary.categoryConcernCounts.tone).toBe(2);
    expect(summary.categoryConcernCounts.length).toBe(1);
    expect(summary.categoryConcernCounts.structure).toBe(0);
    expect(summary.voicePassCount).toBe(2);
    expect(summary.voiceFailCount).toBe(1);
    expect(summary.voicePassRate).toBeCloseTo(2 / 3);
  });

  it('returns only the notes, newest first, capped at 5', async () => {
    const submissions = Array.from({ length: 7 }, (_, i) =>
      fixture({ id: `id-${i}`, submittedAt: `2026-08-${10 + i}T00:00:00.000Z`, note: i % 2 === 0 ? `note-${i}` : undefined }),
    );
    jest.spyOn(store, 'listEditorFeedback').mockResolvedValue(submissions);
    const useCase = new GetWriterFeedbackSummaryUseCase();

    const summary = await useCase.execute(BLOG, 'sam-lee');

    // notes exist on i = 0,2,4,6 -> 4 total, under the cap of 5, newest first
    expect(summary.recentNotes.map((n) => n.note)).toEqual(['note-6', 'note-4', 'note-2', 'note-0']);
  });
});
