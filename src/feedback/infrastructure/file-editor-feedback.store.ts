import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { pathSegment } from '../../common/storage/path-segment';
import type { EditorFeedback } from '../domain/editor-feedback';

/**
 * One JSON file per submission under
 * `~/.eq-ce/feedback/<blogId>/<writerSlug>/<id>.json`.
 *
 * Partitioned by BLOG: a writer is a Calliope author on one blog, and a blog
 * belongs to exactly one client of one tenant — so the same writer slug on
 * two tenants' blogs never shares feedback. Append-only by construction
 * (each submission is its own file) — no read-modify-write race between
 * concurrent submissions.
 */
const FEEDBACK_DIR = join(homedir(), '.eq-ce', 'feedback');

function writerDir(blogId: string, writerSlug: string): string {
  return join(FEEDBACK_DIR, pathSegment(blogId, 'blog id'), pathSegment(writerSlug, 'writer slug'));
}

export async function appendEditorFeedback(feedback: EditorFeedback): Promise<void> {
  const dir = writerDir(feedback.blogId, feedback.writerSlug);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, `${feedback.id}.json`), JSON.stringify(feedback, null, 2) + '\n', 'utf-8');
}

/** Returns [] for a writer with no feedback on this blog yet — not an error, a real and expected state. */
export async function listEditorFeedback(blogId: string, writerSlug: string): Promise<EditorFeedback[]> {
  const dir = writerDir(blogId, writerSlug);
  let fileNames: string[];
  try {
    fileNames = await fs.readdir(dir);
  } catch {
    return [];
  }
  const entries = await Promise.all(
    fileNames
      .filter((name) => name.endsWith('.json'))
      .map(async (name) => {
        try {
          return JSON.parse(await fs.readFile(join(dir, name), 'utf-8')) as EditorFeedback;
        } catch {
          return null;
        }
      }),
  );
  // Belt and braces: never return an entry recorded for another blog.
  return entries.filter((e): e is EditorFeedback => e !== null && e.blogId === blogId);
}
