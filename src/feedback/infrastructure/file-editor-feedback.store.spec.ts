import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { EditorFeedback } from '../domain/editor-feedback';

// The store resolves ~/.eq-ce at import time: point the home directory at a
// throwaway folder BEFORE importing it, so the test never touches real data.
const HOME = mkdtempSync(join(tmpdir(), 'eq-feedback-'));
jest.mock('os', () => ({ ...jest.requireActual<typeof import('os')>('os'), homedir: () => HOME }));
// eslint-disable-next-line @typescript-eslint/no-require-imports -- must load after the os mock above
const { appendEditorFeedback, listEditorFeedback } = require('./file-editor-feedback.store') as typeof import('./file-editor-feedback.store');

const BLOG_A = '11111111-1111-4111-8111-111111111111';
const BLOG_B = '22222222-2222-4222-8222-222222222222';

const entry = (id: string, blogId: string, writerSlug = 'jane-doe'): EditorFeedback => ({
  id,
  blogId,
  draftUuid: `article-${id}`,
  writerSlug,
  flaggedCategories: ['tone'],
  voiceVerdict: 'pass',
  submittedAt: '2026-12-10T00:00:00.000Z',
});

afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('file editor feedback store — per-blog partition', () => {
  it('keeps the same writer slug on two tenants\' blogs completely separate', async () => {
    await appendEditorFeedback(entry('a1', BLOG_A));
    await appendEditorFeedback(entry('a2', BLOG_A));
    await appendEditorFeedback(entry('b1', BLOG_B));

    expect((await listEditorFeedback(BLOG_A, 'jane-doe')).map((e) => e.id).sort()).toEqual(['a1', 'a2']);
    expect((await listEditorFeedback(BLOG_B, 'jane-doe')).map((e) => e.id)).toEqual(['b1']);
  });

  it('returns nothing for a blog with no feedback, and never climbs out of its directory', async () => {
    expect(await listEditorFeedback('33333333-3333-4333-8333-333333333333', 'jane-doe')).toEqual([]);
    // A traversal attempt is flattened into one harmless segment — it cannot reach BLOG_A's files.
    expect(await listEditorFeedback(`../${BLOG_A}`, 'jane-doe')).toEqual([]);
    await expect(listEditorFeedback('', 'jane-doe')).rejects.toThrow(/blog id is empty/);
  });
});
