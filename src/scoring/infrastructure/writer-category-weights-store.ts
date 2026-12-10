import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { pathSegment } from '../../common/storage/path-segment';
import type { MetricCategory } from '../domain/ports/scoring.port';

/**
 * Per-writer critic-weight overrides (P5 / EQ-CE-16), derived from editor
 * feedback, under `~/.eq-ce/writer-weights/<blogId>/<writerSlug>.json`.
 * Partitioned by BLOG (one blog = one client = one tenant), like the
 * feedback they are derived from.
 */
const WRITER_WEIGHTS_DIR = join(homedir(), '.eq-ce', 'writer-weights');

function filePathFor(blogId: string, writerSlug: string): string {
  return join(WRITER_WEIGHTS_DIR, pathSegment(blogId, 'blog id'), `${pathSegment(writerSlug, 'writer slug')}.json`);
}

export interface WriterCategoryWeights {
  /** The Calliope blog these weights belong to. */
  readonly blogId: string;
  readonly writerSlug: string;
  readonly weights: Record<MetricCategory, number>;
  readonly derivedFromSubmissions: number;
  readonly recalibratedAt: string;
}

export async function loadWriterCategoryWeights(blogId: string, writerSlug: string): Promise<WriterCategoryWeights | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePathFor(blogId, writerSlug), 'utf-8')) as WriterCategoryWeights;
    return parsed.blogId === blogId ? parsed : null;
  } catch {
    return null;
  }
}

export async function persistWriterCategoryWeights(weights: WriterCategoryWeights): Promise<void> {
  const file = filePathFor(weights.blogId, weights.writerSlug);
  await fs.mkdir(join(file, '..'), { recursive: true });
  await fs.writeFile(file, JSON.stringify(weights, null, 2) + '\n', 'utf-8');
}
