/**
 * Specs for the cross-job regression log: warning classification,
 * entry reduction from a DraftJob, and the JSONL append/read round trip
 * (tmp dir injected, never the real ~/.eq-ce).
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendRegressionEntry,
  buildRegressionEntry,
  classifyWarnings,
  readRegressionLog,
  type RegressionEntry,
} from './regression-log';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';
import type { DraftJob } from '../infrastructure/draft-job.store';

function fakeJob(overrides: Partial<DraftJob> = {}): DraftJob {
  return {
    jobId: 'job-1',
    status: DraftJobStatus.COMPLETED,
    title: 't',
    excerpt: 'e',
    body: 'b',
    metadata: { metaDescription: 'm', tags: [] },
    sources: ['https://example.com/a'],
    errorMessage: null,
    warning: null,
    voiceMatch: { similarity: 0.9, distanceSigma: null, driftStatus: 'ok', topDeviations: [] },
    voiceMatchHistory: [],
    score: null,
    scoreHistory: [],
    rewriteCount: 2,
    restartCount: 0,
    usage: { inputTokens: 10, outputTokens: 20 },
    writerSlug: 'alex-rivera',
    site: 'pilot.example',
    topic: 'a topic',
    targetQuery: null,
    secondaryQueries: [],
    plagiarism: { passed: true, spans: 0 },
    holds: [],
    completedAt: '2026-10-06T00:00:00.000Z',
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

describe('classifyWarnings', () => {
  it('maps each warning family to a stable token', () => {
    expect(classifyWarnings(null)).toEqual([]);
    expect(classifyWarnings('RESEARCH COLLAPSED: the run retrieved zero source evidence')).toEqual(['research-collapse']);
    expect(classifyWarnings('PLAGIARISM FAIL: the shipped attempt still has 2 verbatim passage(s)')).toEqual([
      'plagiarism-fail',
    ]);
    expect(classifyWarnings('SPAN REPAIR INCOMPLETE: 1 of 2 flagged sentence(s) could not be repaired')).toEqual([
      'repair-incomplete',
    ]);
    expect(classifyWarnings('Fact-check pass (LLM, report-only): 2 claim(s) CONTRADICTED')).toEqual(['fact-check']);
    expect(classifyWarnings('Brief compliance (deterministic, report-only): 1 brief key fact(s) missing')).toEqual([
      'brief-compliance',
    ]);
  });

  it('maps multiple co-occurring warnings and keeps unknown prose as other', () => {
    expect(
      classifyWarnings('RESEARCH COLLAPSED: ... Do not publish. Insights unavailable, drafted without them'),
    ).toEqual(['research-collapse', 'insights-unavailable']);
    expect(classifyWarnings('some totally new warning nobody classified yet')).toEqual(['other']);
  });
});

describe('buildRegressionEntry', () => {
  it('reduces the job to verdicts, tokens, and usage — no body, no warning prose', () => {
    const entry = buildRegressionEntry(
      fakeJob({
        score: {
          overallScore: 87.5,
          categoryScores: { ACCURACY: 90, CLARITY_READABILITY: 85, STRUCTURE_FLOW: 88, SOURCES_EVIDENCE: 82, EDITORIAL: 91, SEO: 79 },
          metrics: [],
          usage: { inputTokens: 0, outputTokens: 0 },
          passBarResult: { pass: true, failures: [], missingMetrics: [] },
        },
        warning: 'PLAGIARISM FAIL: still copied; Fact-check pass (LLM, report-only): 1 claim(s) CONTRADICTED',
        holds: ['plagiarism-fail'],
        topic: 'x'.repeat(500),
      }),
    );
    expect(entry.eqScore).toBe(87.5);
    expect(entry.warningClasses).toEqual(['plagiarism-fail', 'fact-check']);
    expect(entry.holds).toEqual(['plagiarism-fail']);
    expect(entry.topic).toHaveLength(120);
    expect(JSON.stringify(entry)).not.toContain('still copied');
  });
});

describe('append/read round trip', () => {
  let dir: string;
  let logPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eq-regression-'));
    logPath = join(dir, 'regressions.jsonl');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const entry = (jobId: string): RegressionEntry => buildRegressionEntry(fakeJob({ jobId }));

  it('appends one JSON line per entry and reads them back newest-first', async () => {
    expect(await appendRegressionEntry(entry('job-1'), logPath)).toBe(logPath);
    await appendRegressionEntry(entry('job-2'), logPath);
    await appendRegressionEntry(entry('job-3'), logPath);

    const raw = await readFile(logPath, 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(3);

    const entries = await readRegressionLog(logPath);
    expect(entries.map((e) => e.jobId)).toEqual(['job-3', 'job-2', 'job-1']);
  });

  it('respects the read limit', async () => {
    for (let i = 0; i < 5; i++) await appendRegressionEntry(entry(`job-${i}`), logPath);
    const entries = await readRegressionLog(logPath, 2);
    expect(entries.map((e) => e.jobId)).toEqual(['job-4', 'job-3']);
  });

  it('skips malformed lines and reads an empty/missing file as empty', async () => {
    await appendRegressionEntry(entry('job-ok'), logPath);
    await appendRegressionEntry(entry('job-bad'), logPath);
    const raw = await readFile(logPath, 'utf8');
    const lines = raw.trim().split('\n');
    lines[1] = '{"broken": true'; // corrupt the middle line
    await writeFile(logPath, lines.join('\n') + '\n', 'utf8');

    const entries = await readRegressionLog(logPath);
    expect(entries.map((e) => e.jobId)).toEqual(['job-ok']);

    expect(await readRegressionLog(join(dir, 'does-not-exist.jsonl'))).toEqual([]);
  });

  it('appendRegressionEntry swallows I/O errors and returns null', async () => {
    // A path whose parent is a FILE forces mkdir to fail.
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'not a dir', 'utf8');
    expect(await appendRegressionEntry(entry('job-x'), join(blocker, 'regressions.jsonl'))).toBeNull();
  });
});
