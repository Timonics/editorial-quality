import { GetWriterCategoryWeightsUseCase } from './get-writer-category-weights.use-case';
import * as weightsStore from '../../infrastructure/writer-category-weights-store';

const BLOG = '11111111-1111-4111-8111-111111111111';

describe('GetWriterCategoryWeightsUseCase', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns the equal-weight default when the writer has never been recalibrated', async () => {
    jest.spyOn(weightsStore, 'loadWriterCategoryWeights').mockResolvedValue(null);
    const useCase = new GetWriterCategoryWeightsUseCase();

    const weights = await useCase.execute(BLOG, 'never-recalibrated');

    expect(Object.values(weights).every((w) => w === 1)).toBe(true);
  });

  it('returns the persisted weights when a recalibration exists', async () => {
    jest.spyOn(weightsStore, 'loadWriterCategoryWeights').mockResolvedValue({
      blogId: BLOG,
      writerSlug: 'sam-lee',
      weights: { ACCURACY: 3, CLARITY_READABILITY: 1, STRUCTURE_FLOW: 1, SOURCES_EVIDENCE: 1, EDITORIAL: 1, SEO: 1 },
      derivedFromSubmissions: 4,
      recalibratedAt: '2026-08-20T00:00:00.000Z',
    });
    const useCase = new GetWriterCategoryWeightsUseCase();

    const weights = await useCase.execute(BLOG, 'sam-lee');

    expect(weights.ACCURACY).toBe(3);
  });
});
