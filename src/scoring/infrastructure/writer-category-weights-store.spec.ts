import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const HOME = mkdtempSync(join(tmpdir(), 'eq-weights-'));
jest.mock('os', () => ({ ...jest.requireActual<typeof import('os')>('os'), homedir: () => HOME }));
// eslint-disable-next-line @typescript-eslint/no-require-imports -- must load after the os mock above
const store = require('./writer-category-weights-store') as typeof import('./writer-category-weights-store');

const BLOG_A = '11111111-1111-4111-8111-111111111111';
const BLOG_B = '22222222-2222-4222-8222-222222222222';
const weights = { ACCURACY: 3, CLARITY_READABILITY: 1, STRUCTURE_FLOW: 1, SOURCES_EVIDENCE: 1, EDITORIAL: 1, SEO: 1 };

afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('writer category weights store — per-blog partition', () => {
  it("never serves one blog's recalibrated weights for another blog's same-named writer", async () => {
    await store.persistWriterCategoryWeights({
      blogId: BLOG_A,
      writerSlug: 'jane-doe',
      weights,
      derivedFromSubmissions: 4,
      recalibratedAt: '2026-12-10T00:00:00.000Z',
    });

    expect((await store.loadWriterCategoryWeights(BLOG_A, 'jane-doe'))?.weights.ACCURACY).toBe(3);
    expect(await store.loadWriterCategoryWeights(BLOG_B, 'jane-doe')).toBeNull();
  });
});
