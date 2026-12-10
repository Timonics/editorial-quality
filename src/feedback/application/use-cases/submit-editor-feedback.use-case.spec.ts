import { SubmitEditorFeedbackUseCase } from './submit-editor-feedback.use-case';
import * as store from '../../infrastructure/file-editor-feedback.store';

// appendEditorFeedback is always mocked — real file I/O has no place
// in a unit test. Historical context: a sibling spec used to silently
// pollute a real ~/.eq-ce/ file when this wasn't done consistently.
describe('SubmitEditorFeedbackUseCase', () => {
  let appendSpy: jest.SpyInstance;

  beforeEach(() => {
    appendSpy = jest.spyOn(store, 'appendEditorFeedback').mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const baseInput = {
    blogId: '11111111-1111-4111-8111-111111111111',
    draftUuid: 'draft-uuid-1',
    writerSlug: 'sam-lee',
    flaggedCategories: ['tone', 'length'],
    voiceVerdict: 'pass' as const,
    note: 'Great voice match.',
    reviewer: 'michael',
  };

  it('persists a valid submission and returns it with a generated id and timestamp', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    const result = await useCase.execute(baseInput);

    expect(result.id).toBeTruthy();
    expect(result.submittedAt).toBeTruthy();
    expect(result.draftUuid).toBe('draft-uuid-1');
    expect(result.flaggedCategories).toEqual(['tone', 'length']);
    expect(appendSpy).toHaveBeenCalledWith(result);
  });

  it('rejects a missing draftUuid', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    await expect(useCase.execute({ ...baseInput, draftUuid: '' })).rejects.toThrow('draftUuid is required');
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it('rejects a missing writerSlug', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    await expect(useCase.execute({ ...baseInput, writerSlug: '' })).rejects.toThrow('writerSlug is required');
  });

  it('rejects a voiceVerdict that is not "pass" or "fail"', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    await expect(useCase.execute({ ...baseInput, voiceVerdict: 'maybe' })).rejects.toThrow(/voiceVerdict must be/);
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it('rejects an unknown feedback category, naming exactly which one', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    await expect(useCase.execute({ ...baseInput, flaggedCategories: ['tone', 'vibes'] })).rejects.toThrow(/Unknown feedback category: vibes/);
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it('allows an empty flaggedCategories list — no concerns raised is a real, valid outcome', async () => {
    const useCase = new SubmitEditorFeedbackUseCase();
    const result = await useCase.execute({ ...baseInput, flaggedCategories: [] });
    expect(result.flaggedCategories).toEqual([]);
  });
});
