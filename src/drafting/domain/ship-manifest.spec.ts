/**
 * Specs for the ship-manifest serializer + writer. The write spec uses an
 * injected tmp dir (same pattern as crawler-corpus.spec.ts) — never touches
 * the real ~/.eq-ce/ship.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildShipManifest, writeShipManifest } from './ship-manifest';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';
import type { DraftJob } from '../infrastructure/draft-job.store';

const WRITTEN_AT = '2026-10-02T12:00:00.000Z';

function completedJob(overrides: Partial<DraftJob> = {}): DraftJob {
  return {
    jobId: 'job-123',
    status: DraftJobStatus.COMPLETED,
    title: 'Markets rally as rates hold steady',
    excerpt: 'Stocks climbed after the central bank left rates unchanged.',
    body: 'First paragraph of the body.\n\nSecond paragraph, with more detail.',
    metadata: { metaDescription: 'SEO description here', tags: ['markets', 'rates'] },
    sources: ['https://example.com/story', 'https://other.org/report'],
    errorMessage: null,
    warning: 'Insights unavailable, drafted without them',
    voiceMatch: {
      similarity: 0.99,
      distanceSigma: 0.3,
      driftStatus: 'ok',
      topDeviations: [],
    },
    voiceMatchHistory: [],
    score: {
      overallScore: 87.5,
      categoryScores: {
        ACCURACY: 90,
        CLARITY_READABILITY: 85,
        STRUCTURE_FLOW: 88,
        SOURCES_EVIDENCE: 82,
        EDITORIAL: 91,
        SEO: 79,
      },
      metrics: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      passBarResult: { pass: true, failures: [], missingMetrics: [] },
    },
    scoreHistory: [],
    rewriteCount: 2,
    restartCount: 0,
    usage: { inputTokens: 1200, outputTokens: 3400 },
    writerSlug: 'alex-rivera',
    site: 'pilot.example',
    topic: 'rate decision market reaction',
    targetQuery: null,
    secondaryQueries: [],
    plagiarism: { passed: true, spans: 0 },
    holds: [],
    completedAt: WRITTEN_AT,
    currentPhase: 'finalized',
    phaseDetail: null,
    phaseStartedAt: null,
    log: [],
    startedAt: 1700000000000,
    // Per-draft blogUuid: null in the spec (no operator override);
    // the publish step falls back to CALLIOPE_BLOG_ID from env.
    blogUuid: null,
    ...overrides,
  };
}

describe('buildShipManifest', () => {
  it('renders a COMPLETED job with frontmatter values and the full body after it', () => {
    const md = buildShipManifest(completedJob(), WRITTEN_AT);
    const [frontmatter, rest] = md.split('---\n\n');

    expect(frontmatter).toContain('jobId: job-123');
    expect(frontmatter).toContain('status: COMPLETED');
    expect(frontmatter).toContain('title: Markets rally as rates hold steady');
    expect(frontmatter).toContain('excerpt: Stocks climbed after the central bank left rates unchanged.');
    expect(frontmatter).toContain('metaDescription: SEO description here');
    expect(frontmatter).toContain("tags: [markets, rates]");
    expect(frontmatter).toContain('writerSlug: alex-rivera');
    expect(frontmatter).toContain('site: pilot.example');
    expect(frontmatter).toContain('topic: rate decision market reaction');
    expect(frontmatter).toContain('rewriteCount: 2');
    expect(frontmatter).toContain('eqScore: 87.5');
    expect(frontmatter).toContain('eqCategories: { ACCURACY: 90, CLARITY_READABILITY: 85, STRUCTURE_FLOW: 88, SOURCES_EVIDENCE: 82, EDITORIAL: 91, SEO: 79 }');
    expect(frontmatter).toContain('voiceMatch: { similarity: 0.99, driftStatus: ok }');
    expect(frontmatter).toContain('plagiarism: { passed: true, spans: 0 }');
    expect(frontmatter).toContain('holds: []');
    expect(frontmatter).toContain('  - https://example.com/story');
    expect(frontmatter).toContain('  - https://other.org/report');
    expect(frontmatter).toContain('warning: Insights unavailable, drafted without them');
    expect(frontmatter).toContain('usage: { inputTokens: 1200, outputTokens: 3400 }');
    expect(frontmatter).toContain(`draftedAt: ${WRITTEN_AT}`);
    expect(frontmatter).toContain('shipToBlog: { categoryId: null, slug: null, coverImageUrl: null }');

    expect(rest).toBe('# Markets rally as rates hold steady\n\nFirst paragraph of the body.\n\nSecond paragraph, with more detail.\n');
  });

  it('renders a failing plagiarism verdict and an honest null score when present', () => {
    const md = buildShipManifest(
      completedJob({ plagiarism: { passed: false, spans: 3 }, score: null, voiceMatch: null }),
      WRITTEN_AT,
    );
    expect(md).toContain('plagiarism: { passed: false, spans: 3 }');
    expect(md).toContain('eqScore: null');
    expect(md).toContain('voiceMatch: null');
    expect(md).toContain('eqCategories: null');
  });

  it('carries ship-stopper holds into the frontmatter so the ship gate can see them', () => {
    const md = buildShipManifest(
      completedJob({ holds: ['research-collapse', 'repair-failed'] }),
      WRITTEN_AT,
    );
    expect(md).toContain('holds: [research-collapse, repair-failed]');
  });

  it('folds a multiline topic to a single frontmatter line', () => {
    const md = buildShipManifest(
      completedJob({ topic: 'Why rates matter\n\nA two-paragraph brief:\n- point one\n- point two' }),
      WRITTEN_AT,
    );
    expect(md).toContain('topic: "Why rates matter A two-paragraph brief: - point one - point two"');
    // The folded topic occupies exactly one line in the frontmatter.
    const topicLine = md.split('\n').find((l) => l.startsWith('topic:'));
    expect(topicLine).toBeDefined();
    expect(md.split('\n').filter((l) => l.startsWith('topic:'))).toHaveLength(1);
  });

  it('YAML-escapes scalars that would otherwise corrupt the frontmatter', () => {
    const md = buildShipManifest(
      completedJob({
        title: 'Rates: the "big" decision #2',
        metadata: { metaDescription: 'line one\nline two', tags: ['fed: watch'] },
        sources: [],
      }),
      WRITTEN_AT,
    );
    // ':' / '#' / quotes / newline all force JSON-quoted form — one line each.
    expect(md).toContain('title: "Rates: the \\"big\\" decision #2"');
    expect(md).toContain('metaDescription: "line one\\nline two"');
    expect(md).toContain('tags: ["fed: watch"]');
    expect(md).toContain('sources: []');
  });

  it('renders a FAILED job frontmatter-only with status and errorMessage, no body', () => {
    const md = buildShipManifest(
      completedJob({
        status: DraftJobStatus.FAILED,
        title: null,
        excerpt: null,
        body: null,
        metadata: null,
        errorMessage: 'Claude returned no text content after the tool loop completed.',
      }),
      WRITTEN_AT,
    );
    expect(md).toContain('status: FAILED');
    expect(md).toContain('errorMessage: Claude returned no text content after the tool loop completed.');
    expect(md).toContain('writerSlug: alex-rivera');
    expect(md).toContain('usage: { inputTokens: 1200, outputTokens: 3400 }');
    // No article content sections at all.
    expect(md).not.toContain('eqScore');
    expect(md).not.toContain('shipToBlog');
    expect(md).not.toContain('# ');
    expect(md.split('---')).toHaveLength(3); // opening + closing fence only
  });
});

describe('writeShipManifest', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eq-ship-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes <dir>/<jobId>.md and the content round-trips with the body after the frontmatter', async () => {
    const job = completedJob();
    const path = await writeShipManifest(job, dir);
    expect(path).toBe(join(dir, 'job-123.md'));

    const written = await readFile(path, 'utf8');
    expect(written.startsWith('---\n')).toBe(true);
    const [frontmatter, rest] = written.split('---\n\n');
    expect(frontmatter).toContain('jobId: job-123');
    expect(rest).toContain('# Markets rally as rates hold steady');
    expect(rest).toContain('Second paragraph, with more detail.');
    // Round-trip through the pure builder — written bytes are exactly what
    // buildShipManifest produces (writtenAt recovered from the file itself).
    expect(written).toBe(buildShipManifest(job, written.match(/draftedAt: (.*)/)![1]));
  });
});
