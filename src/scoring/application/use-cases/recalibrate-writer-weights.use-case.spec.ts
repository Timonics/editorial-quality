import { RecalibrateWriterWeightsUseCase } from './recalibrate-writer-weights.use-case';
import { GetWriterFeedbackSummaryUseCase } from '../../../feedback/application/use-cases/get-writer-feedback-summary.use-case';
import * as weightsStore from '../../infrastructure/writer-category-weights-store';
import type { WriterFeedbackSummary } from '../../../feedback/domain/editor-feedback';

const BLOG = '11111111-1111-4111-8111-111111111111';

// persistWriterCategoryWeights is always mocked — no real file I/O in a
// unit test (see this session's earlier lesson: an un-mocked write
// silently polluted a real ~/.eq-ce/ file when this wasn't done consistently).
function fakeSummaryUseCase(summary: WriterFeedbackSummary): GetWriterFeedbackSummaryUseCase {
  return { execute: jest.fn().mockResolvedValue(summary) };
}

function zeroedSummary(overrides: Partial<WriterFeedbackSummary> = {}): WriterFeedbackSummary {
  return {
    blogId: BLOG,
    writerSlug: 'sam-lee',
    totalSubmissions: 0,
    categoryConcernCounts: { tone: 0, structure: 0, missingAngle: 0, factual: 0, sourceQuality: 0, offBrand: 0, length: 0, seo: 0 },
    voicePassCount: 0,
    voiceFailCount: 0,
    voicePassRate: null,
    recentNotes: [],
    ...overrides,
  };
}

describe('RecalibrateWriterWeightsUseCase', () => {
  let persistSpy: jest.SpyInstance;

  beforeEach(() => {
    persistSpy = jest.spyOn(weightsStore, 'persistWriterCategoryWeights').mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('throws a clear error when the writer has no feedback yet', async () => {
    const useCase = new RecalibrateWriterWeightsUseCase(fakeSummaryUseCase(zeroedSummary()));
    await expect(useCase.execute(BLOG, 'sam-lee')).rejects.toThrow(/No editor feedback for "sam-lee" yet/);
    expect(persistSpy).not.toHaveBeenCalled();
  });

  it('falls back to equal weights when submissions exist but no category was ever flagged', async () => {
    const summary = zeroedSummary({ totalSubmissions: 3, voicePassCount: 3 });
    const useCase = new RecalibrateWriterWeightsUseCase(fakeSummaryUseCase(summary));

    const result = await useCase.execute(BLOG, 'sam-lee');

    expect(Object.values(result.weights).every((w) => w === 1)).toBe(true);
    expect(persistSpy).toHaveBeenCalledWith(result);
  });

  it('boosts the EQ category most correlated with the most-flagged feedback category', async () => {
    // "factual" maps directly to ACCURACY (see feedback-category-mapping.ts) — flagged in every submission.
    const summary = zeroedSummary({
      totalSubmissions: 4,
      categoryConcernCounts: { tone: 0, structure: 0, missingAngle: 0, factual: 4, sourceQuality: 0, offBrand: 0, length: 0, seo: 0 },
    });
    const useCase = new RecalibrateWriterWeightsUseCase(fakeSummaryUseCase(summary));

    const result = await useCase.execute(BLOG, 'sam-lee');

    expect(result.weights.ACCURACY).toBeGreaterThan(result.weights.SOURCES_EVIDENCE);
    expect(result.weights.ACCURACY).toBe(3); // 1 + (4/4)*2 = 3, all concern-share on one category
    expect(result.weights.SOURCES_EVIDENCE).toBe(1);
    expect(result.derivedFromSubmissions).toBe(4);
  });

  it('splits weight proportionally across categories when multiple are flagged', async () => {
    // tone -> CLARITY_READABILITY, structure -> STRUCTURE_FLOW, split 3:1.
    const summary = zeroedSummary({
      totalSubmissions: 4,
      categoryConcernCounts: { tone: 3, structure: 1, missingAngle: 0, factual: 0, sourceQuality: 0, offBrand: 0, length: 0, seo: 0 },
    });
    const useCase = new RecalibrateWriterWeightsUseCase(fakeSummaryUseCase(summary));

    const result = await useCase.execute(BLOG, 'sam-lee');

    expect(result.weights.CLARITY_READABILITY).toBeCloseTo(1 + (3 / 4) * 2, 5);
    expect(result.weights.STRUCTURE_FLOW).toBeCloseTo(1 + (1 / 4) * 2, 5);
    expect(result.weights.EDITORIAL).toBe(1);
  });
});
