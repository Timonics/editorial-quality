/* eslint-disable @typescript-eslint/unbound-method -- well-known false positive: expect(mock.method).toHaveBeenCalled() references the method without calling it, which this rule can't distinguish from a real unbound-`this` bug on a jest mock. */
import { randomUUID } from 'node:crypto';
import type { ModuleRef } from '@nestjs/core';
import { DraftArticleUseCase } from './draft-article.use-case';
import { DraftJobStore } from '../../infrastructure/draft-job.store';
import {
  fingerprintResearchRequest,
  type ResearchBundle,
  type ResearchFingerprintInput,
} from '../../domain/research-bundle';
import { DraftJobStatus } from '../../presentation/graphql/draft-job.type';
import type { DraftArticleResult, LlmPort } from '../../domain/ports/llm.port';
import type { ArticleScore, MetricResult, ScoringPort } from '../../../scoring/domain/ports/scoring.port';
import type { SiteThreshold } from '../../../scoring/domain/threshold';
import type { WriterPersona } from '../../../persona/domain/value-objects/writer-persona.vo';
import type { GetWriterPersonaUseCase } from '../../../persona/application/use-cases/get-writer-persona.use-case';
import type { GetSiteThresholdUseCase } from '../../../scoring/application/use-cases/get-site-threshold.use-case';
import type { DraftGateSiteThresholdUseCase } from '../../../scoring/application/use-cases/draft-gate-site-threshold.use-case';
import type { DraftGatePersonaCollapseUseCase } from '../../../scoring/application/use-cases/draft-gate-persona-collapse.use-case';
import type { AppConfigService } from '../../../config/app-config.service';
import type { PinoLogger } from 'nestjs-pino';
import type { VoiceMatchResult } from '../../../persona/domain/voice-match';
import { SERP_LANDSCAPE_BUILDER } from '../../../seo/domain/ports/serp-landscape.port';
import type { SerpLandscape } from '../../../seo/domain/serp-landscape';

// Mocked so tests can deterministically control driftStatus without depending on real
// text-vectorization thresholds — scoreVoiceMatch's own statistics are already covered
// directly in voice-match.spec.ts; this file only tests the USE CASE's orchestration
// (does a flagged drift status actually trigger a rewrite, with drift feedback).
jest.mock('../../../persona/domain/voice-match', () => ({ scoreVoiceMatch: jest.fn() }));
import { scoreVoiceMatch } from '../../../persona/domain/voice-match';

// Ship-manifest writes are a fire-and-forget side effect of the terminal
// transition; mock the module so specs never touch the real ~/.eq-ce/ship
// and can assert the hook (and its failure isolation) directly.
jest.mock('../../domain/ship-manifest', () => ({
  SHIP_MANIFEST_HOME: '/tmp/eq-ship-test',
  writeShipManifest: jest.fn().mockResolvedValue('/tmp/eq-ship-test/job.md'),
}));
import { writeShipManifest } from '../../domain/ship-manifest';

// Regression-log appends are the same kind of fire-and-forget side effect
// as the manifest: mock the module so specs never touch the real
// ~/.eq-ce/regressions.jsonl and can assert the hook fired.
jest.mock('../../domain/regression-log', () => {
  const actual = jest.requireActual<typeof import('../../domain/regression-log')>('../../domain/regression-log');
  return {
    REGRESSION_LOG_HOME: '/tmp/eq-regression-test/regressions.jsonl',
    appendRegressionEntry: jest.fn().mockResolvedValue('/tmp/eq-regression-test/regressions.jsonl'),
    buildRegressionEntry: actual.buildRegressionEntry,
    readRegressionLog: jest.fn(),
  };
});
import { appendRegressionEntry } from '../../domain/regression-log';

/**
 * Live-verifying the rewrite loop end-to-end got blocked by OpenRouter's
 * real daily free-tier quota being exhausted mid-session (confirmed via
 * their own "Rate limit exceeded: free-models-per-day" error, not a
 * transient burst). This is a mocked integration test of the actual
 * orchestration logic instead — real live verification of the
 * underlying pieces (mechanical metrics, the LLM-judge call, threshold
 * calibration) already happened separately; this covers what those
 * live runs couldn't reach: does the LOOP itself behave correctly
 * (revise count, early-stop-on-pass, the 3-attempt cap)?
 */

function fakeLogger(): PinoLogger {
  const fake: Pick<PinoLogger, 'setContext' | 'info' | 'warn' | 'error' | 'debug'> = {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return fake as unknown as PinoLogger;
}

function fakePersona(): WriterPersona {
  return {
    writerSlug: 'alex-rivera',
    writerName: 'Alex Rivera',
    articleCount: 5,
    styleVector: {
      meanSentenceLength: 0.3, sentenceLengthVariance: 0.1, meanParagraphLength: 0.2, sentenceStarterVariety: 0.9,
      typeTokenRatio: 0.5, functionWordRatio: 0.4, avgWordLength: 0.4, hapaxRatio: 0.3,
      contractionRate: 0.1, passiveVoiceMarkers: 0.05, questionDensity: 0.02, emDashDensity: 0.02,
      parentheticalDensity: 0.02, exclamationDensity: 0.01, attributionDensity: 0.1, hedgingDensity: 0.02,
      superlativeDensity: 0.05, numberDensity: 0.2,
    },
    description: 'writes short punchy sentences',
    articleVectors: [],
    // Default em-dash density for test fixtures — the production code
    // computes this from the writer's corpus in GetWriterPersonaUseCase.
    emDashDensityPer200Words: 0.8,
    // No corpus-derived link habit for test fixtures — the production
    // value comes from GetWriterPersonaUseCase.
    externalLinksPerArticle: null,
    // Persona hardening: fixtures carry neutral zero targets — production
    // computes them from the writer's filtered corpus sample.
    voiceTargets: {
      avgSentenceWords: 0, avgParagraphWords: 0, contractionsPer100Words: 0, questionsPer200Words: 0,
      emDashesPer200Words: 0, parentheticalsPer200Words: 0, exclamationsPer200Words: 0, hedgesPer200Words: 0,
      superlativesPer200Words: 0, numeralsPer200Words: 0, attributionsPer200Words: 0,
    },
    confidence: 'low',
    // Phase 2 / multi-site corpus routing: tests use the Calliope path by default.
    // Crawler-specific paths are exercised in crawler-corpus.spec.ts.
    corpusSource: 'calliope',
    crawlerMetadata: null,
  };
}

function draft(body = 'draft body'): DraftArticleResult {
  return {
    title: 't',
    excerpt: 'e',
    body,
    metadata: { metaDescription: 'm', tags: [] },
    sources: ['https://example.com/study'],
    // Well-researched default: every fixture draft carries one evidence
    // snippet so the research-collapse gate (zero evidence = skip the
    // rewrite loop + hold the job) doesn't fire on tests that aren't
    // about collapse. Tests for the gate itself override with [].
    searchEvidence: [
      {
        url: 'https://example.com/study',
        content: 'A study snippet the draft draws on, with no load-bearing numbers.',
      },
    ],
    // Minimal VALID claim ledger (round-2 code validation): the entry's
    // URL is in sources, its tier matches the domain allowlist
    // (example.com is unlisted -> aggregator), so the validation pass
    // marks the draft 'ok'. Mocks without this would all route to human
    // review and pollute unrelated warning assertions.
    claimLedger: [
      {
        id: 'c1',
        claim: 'A grounded fact from the study.',
        source_url: 'https://example.com/study',
        tier: 'aggregator' as const,
        source_date: null,
        derived: false,
        quote: 'The study states the fact plainly.',
        status: 'reported' as const,
      },
    ],
  };
}

function articleScore(
  overallScore: number,
  failedCategories: Array<keyof ArticleScore['categoryScores']> = [],
  extraMetrics: MetricResult[] = [],
): ArticleScore {
  const base = 90;
  const categoryScores: ArticleScore['categoryScores'] = {
    ACCURACY: base, CLARITY_READABILITY: base, STRUCTURE_FLOW: base, SOURCES_EVIDENCE: base, EDITORIAL: base, SEO: base,
  };
  for (const c of failedCategories) categoryScores[c] = 20;
  return { overallScore, categoryScores, metrics: [...extraMetrics], usage: { inputTokens: 0, outputTokens: 0 }, passBarResult: { pass: true, failures: [], missingMetrics: [] } };
}

/**
 * Build an ArticleScore whose pass-bar is failing. Used by Ticket 9's
 * integration tests for the AI-hallmarks rewrite loop — the test
 * asserts the draft → score → rewrite chain handles a failed pass-bar
 * exactly like a failed category score (rewrite, with specific feedback).
 */
function articleScoreWithPassBar(
  passBarResult: ArticleScore['passBarResult'],
  overallScore: number = 90,
): ArticleScore {
  const base = 90;
  const categoryScores: ArticleScore['categoryScores'] = {
    ACCURACY: base, CLARITY_READABILITY: base, STRUCTURE_FLOW: base, SOURCES_EVIDENCE: base, EDITORIAL: base, SEO: base,
  };
  // When the pass-bar fails, overallScore is clamped to 0 (see buildArticleScore).
  return {
    overallScore: passBarResult.pass ? overallScore : 0,
    categoryScores,
    metrics: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    passBarResult,
  };
}

/** Matches what the REAL scoreVoiceMatch naturally returns for fakePersona()'s empty articleVectors — the default across every test that isn't specifically exercising drift. */
function insufficientDataVoiceMatch(): VoiceMatchResult {
  return {
    writerSlug: 'alex-rivera',
    similarity: 0.9,
    distanceSigma: null,
    driftStatus: 'insufficient_data',
    topDeviations: [],
    citationDensityPer100Words: 0,
  };
}

function flaggedVoiceMatch(): VoiceMatchResult {
  return {
    writerSlug: 'alex-rivera',
    similarity: 0.937,
    distanceSigma: 2.8,
    driftStatus: 'flagged',
    topDeviations: [{ feature: 'meanParagraphLength', draftValue: 0.318, writerMean: 0.122, sigma: 12.96 }],
    citationDensityPer100Words: 1.1,
  };
}

function okVoiceMatch(): VoiceMatchResult {
  return {
    writerSlug: 'alex-rivera',
    similarity: 0.99,
    distanceSigma: 0.3,
    driftStatus: 'ok',
    topDeviations: [],
    citationDensityPer100Words: 1.1,
  };
}

const threshold: SiteThreshold = {
  site: 'pilot.example',
  overallThreshold: 80,
  categoryFloors: { ACCURACY: 70, CLARITY_READABILITY: 70, STRUCTURE_FLOW: 70, SOURCES_EVIDENCE: 70, EDITORIAL: 70, SEO: 70 },
  sampleSize: 20,
  calibratedAt: '2026-08-14T00:00:00.000Z',
};

function buildUseCase(overrides: {
  threshold?: SiteThreshold | null;
  scores?: ArticleScore[];
  reviseResults?: DraftArticleResult[];
  draftUsage?: { inputTokens: number; outputTokens: number };
  scoreError?: Error;
  /** Errors the LLM draft step throws (one per call, FIFO) before it starts succeeding. */
  draftRejections?: Error[];
  /** Errors the LLM revise step throws (one per call, FIFO) before the reviseResults sequence takes over. */
  reviseRejections?: Error[];
  /** Errors the scoring step throws (one per call, FIFO) before the `scores` sequence takes over. */
  scoreRejections?: Error[];
  /** Error persona resolution rejects with (defaults to a resolved fakePersona). */
  personaError?: Error;
  /** Full override for draftArticle's result (e.g. to attach searchEvidence). Default: draft('original'). */
  draftResult?: DraftArticleResult;
  /** One entry per scoreVoiceMatch call (initial + one per revise); last entry repeats if calls exceed the array. Defaults to always insufficient_data, matching every test that isn't specifically about drift. */
  voiceMatchSequence?: VoiceMatchResult[];
  /** Override for the site-threshold gate use case. Default: a stub that returns the test's `threshold` (or throws like the real gate would). */
    gateSiteThresholdOverride?: (site: string) => Promise<unknown>;
  /** Override for the persona-collapse gate use case. Default: returns {status:'pass'}. */
  gatePersonaCollapseOverride?: (site: string, writerSlug: string) => Promise<unknown>;
  /** Direct override for the inner return when using a custom gate. */
  gatePersonaCollapseReturn?: { status: 'unchecked' } | { status: 'pass' } | { status: 'warn'; message: string; pairedWith: string[] };
  /**
   * When set, the llm mock gains a `research` implementation (the
   * ResearchBundle-producing half of the pipeline). Tests that don't set it
   * exercise the backward-compatible self-contained draftArticle(request)
   * path — the port's research method is optional.
   */
  research?: jest.Mock;
  /**
   * When set, the llm mock gains a `completeText` implementation (the
   * one-shot bounded completion the absence-claim sweep judge uses).
   * Tests that don't set it exercise the sweep's no-implementation
   * degradation (returns zero contradictions, pipeline unaffected).
   */
  completeText?: jest.Mock;
  /**
   * Optional Nest ModuleRef stub: `get()` is consulted for ClientRegistry /
   * ClientSettings so tests can exercise per-client LLM resolution. Absent →
   * the use case sees no registry and drafts fall back to the env default.
   */
  moduleRef?: ModuleRef;
}) {
  const scores = overrides.scores ?? [articleScore(90)];
  const reviseResults = overrides.reviseResults ?? [];
  const voiceMatchSequence = overrides.voiceMatchSequence ?? [insufficientDataVoiceMatch()];
  const draftRejections = [...(overrides.draftRejections ?? [])];
  const reviseRejections = [...(overrides.reviseRejections ?? [])];
  const scoreRejections = [...(overrides.scoreRejections ?? [])];
  let scoreCallIndex = 0;
  let reviseCallIndex = 0;
  let voiceMatchCallIndex = 0;

  jest.mocked(scoreVoiceMatch).mockReset();
  jest.mocked(scoreVoiceMatch).mockImplementation(() => voiceMatchSequence[Math.min(voiceMatchCallIndex++, voiceMatchSequence.length - 1)]);
  jest.mocked(writeShipManifest).mockReset();
  jest.mocked(writeShipManifest).mockResolvedValue('/tmp/eq-ship-test/job.md');
  jest.mocked(appendRegressionEntry).mockReset();
  jest.mocked(appendRegressionEntry).mockResolvedValue('/tmp/eq-regression-test/regressions.jsonl');

  const getPersona: Pick<GetWriterPersonaUseCase, 'execute'> = {
    execute: jest
      .fn()
      .mockImplementation(() =>
        overrides.personaError ? Promise.reject(overrides.personaError) : Promise.resolve(fakePersona()),
      ),
  };
  const llm: LlmPort = {
    draftArticle: jest.fn().mockImplementation(() => {
      const rejection = draftRejections.shift();
      return rejection ? Promise.reject(rejection) : Promise.resolve({ ...(overrides.draftResult ?? draft('original')), usage: overrides.draftUsage });
    }),
    judgeArticle: jest.fn(),
    reviseArticle: jest.fn().mockImplementation(() => {
      const rejection = reviseRejections.shift();
      return rejection
        ? Promise.reject(rejection)
        : Promise.resolve(reviseResults[reviseCallIndex++] ?? draft(`revised-${reviseCallIndex}`));
    }),
    ...(overrides.research ? { research: overrides.research } : {}),
    ...(overrides.completeText ? { completeText: overrides.completeText } : {}),
  };
  const scoring: ScoringPort = {
    scoreArticle: jest.fn().mockImplementation(() => {
      const rejection = scoreRejections.shift();
      if (rejection) return Promise.reject(rejection);
      if (overrides.scoreError) return Promise.reject(overrides.scoreError);
      return Promise.resolve(scores[Math.min(scoreCallIndex++, scores.length - 1)]);
    }),
  };
  const getThreshold: Pick<GetSiteThresholdUseCase, 'execute'> = {
    execute: jest.fn().mockResolvedValue(overrides.threshold === undefined ? threshold : overrides.threshold),
  };
  const jobs = new DraftJobStore();
  const logger = fakeLogger();
  const config: Pick<AppConfigService, 'llmProvider' | 'anthropic'> = {
    llmProvider: 'anthropic',
    anthropic: { apiKey: undefined, model: 'claude-sonnet-5', baseUrl: undefined },
  };

  // Default gate stubs: both gates pass. Tests that exercise the gates
  // override these via the `gateSiteThresholdOverride` / `gatePersonaCollapseOverride`
  // buildUseCase options added below.
  // Cast the union 'Mock | override' to a single jest.fn shape — overrides are always
  // jest.fn() implementations already; narrowing the union at the call site keeps TS happy
  // without losing runtime type-safety (the actual injected dependency is still typed).
  const gateSiteThresholdOverrideMock =
    overrides.gateSiteThresholdOverride ??
    jest.fn().mockImplementation(() => {
      // Default pass: forward the test's `threshold` (no override) when it's set.
      // The throw branch only fires if a test passed neither a threshold nor an override.
      if (overrides.threshold === undefined) return threshold;
      if (overrides.threshold === null) throw new Error('default gateSiteThreshold mock has no threshold');
      return overrides.threshold;
    });
  const gateSiteThreshold = {
    execute: gateSiteThresholdOverrideMock,
  } as unknown as DraftGateSiteThresholdUseCase;
  const gatePersonaCollapseOverrideMock = (overrides.gatePersonaCollapseOverride ?? jest.fn().mockResolvedValue({ status: 'pass' })) as jest.Mock;
  const gatePersonaCollapse = {
    execute: overrides.gatePersonaCollapseReturn
      ? jest.fn().mockResolvedValue(overrides.gatePersonaCollapseReturn)
      : gatePersonaCollapseOverrideMock,
  } as unknown as DraftGatePersonaCollapseUseCase;

  const useCase = new DraftArticleUseCase(
    getPersona as unknown as GetWriterPersonaUseCase,
    llm,
    scoring,
    getThreshold,
    gateSiteThreshold,
    gatePersonaCollapse,
    jobs,
    config as AppConfigService,
    logger,
    overrides.moduleRef,
  );
  return { useCase, llm: llm as jest.Mocked<LlmPort>, scoring: scoring as jest.Mocked<ScoringPort>, jobs, gatePersonaCollapse, logger };
}

describe('DraftArticleUseCase rewrite loop', () => {
  it('rewrites on flagged voice-drift alone — drift does not require the EQ score to also fail (calibrated site)', async () => {
    // Drift must drive rewrites regardless of whether the EQ score also fails the bar.
    const { useCase, llm } = buildUseCase({
      threshold,
      scores: [articleScore(95)], // passes the bar — EQ-only path would never trigger a rewrite
      voiceMatchSequence: [flaggedVoiceMatch(), okVoiceMatch()],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    expect(job.rewriteCount).toBe(1);
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.voiceMatch?.driftStatus).toBe('ok');
    const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedbackArg).toContain('Voice drift flagged');
  });

  it('keeps the union of sources across rewrite attempts in the completed job record', async () => {
    // Regression for live jobs 05416a5f / b7daedde: the winning rewrite
    // retrieved nothing (sources: []), and the final update used only the
    // winning attempt's list, wiping the manifest. The job record must
    // carry the union of every attempt's sources.
    const { useCase, llm } = buildUseCase({
      threshold,
      scores: [articleScore(50), articleScore(90)], // first fails the bar, rewrite passes
      reviseResults: [{ ...draft('rewritten'), sources: [] }],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.sources).toContain('https://example.com/study');
  });

  it('holds the job and skips the rewrite loop entirely when research collapsed (zero retrieved evidence)', async () => {
    // Live: bb4727bd — the run retrieved nothing, yet the pipeline scored
    // and rewrote as if research had happened. A collapsed run completes
    // (the text may still help a human) but must not rewrite, and the job
    // carries a loud hold the dashboard can filter on.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(50)], // would normally force a rewrite
      draftResult: { ...draft('original'), sources: [], searchEvidence: [] },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.rewriteCount).toBe(0);
    expect(job.warning).toContain('RESEARCH COLLAPSED');
    expect(job.holds).toContain('research-collapse');
  });

  it('does NOT hold a normal well-researched draft (holds stays empty)', async () => {
    const { useCase } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: {
        ...draft('entirely original prose that shares no eight word run with the evidence snippet'),
        searchEvidence: [{ url: 'https://example.com/study', content: 'Some unrelated evidence snippet content.' }],
      },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.holds).toEqual([]);
    expect(job.warning ?? '').not.toContain('RESEARCH COLLAPSED');
  });

  it('never completes with unresolved plagiarism: dedicated repairs exhaust per attempt, the job restarts, and MAX_JOB_ATTEMPTS backstops to FAILED', async () => {
    const copied =
      'Original framing before the copy. The trial ran for fourteen months across three sites. Original after.';
    const evidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
          'and recorded twelve adverse events, most of them minor.',
      },
    ];
    // Batch B4 MUST-fix: every pipeline attempt spends its revision budget on
    // copied text — now capped by MAX_TOTAL_REVISIONS (4) — then throws the
    // retryable plagiarism error; the job loop restarts fresh from
    // RESEARCHING until MAX_JOB_ATTEMPTS (10) backstops to FAILED.
    // The job must never reach COMPLETED with copied text.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)], // every score passes — the quality budget never engages
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: { ...draft(copied), searchEvidence: evidence },
      reviseResults: Array.from({ length: 60 }, () => draft(copied)),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.FAILED);
    expect(job.errorMessage).toContain('after 10 attempts');
    expect(job.errorMessage).toContain('Verbatim plagiarism unresolved');
    // 4 total revisions per attempt (MAX_TOTAL_REVISIONS) x 10 attempts.
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(40);
    expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(10);
    // FAILED, not COMPLETED-with-hold: the legacy plagiarism-fail hold is
    // never set on new jobs.
    expect(job.holds ?? []).not.toContain('plagiarism-fail');
  });

  it('plagiarism repairs continue past the exhausted quality budget, then the attempt throws retryable', async () => {
    const copied = 'The trial ran for fourteen months across three sites.';
    const evidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
          'and recorded twelve adverse events, most of them minor.',
      },
    ];
    // Quality AND plagiarism both fail: revisions 1-3 consume one slot from
    // EACH budget, revision 4 is a plagiarism-only repair (quality budget
    // exhausted), then MAX_TOTAL_REVISIONS (4) stops the loop and the attempt
    // still ends in the retryable throw — 4 revisions per attempt.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(50)], // below the 80 threshold every time
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: { ...draft(`A frame before. ${copied} A frame after.`), searchEvidence: evidence },
      reviseResults: Array.from({ length: 60 }, () => draft(`A frame before. ${copied} A frame after.`)),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.FAILED);
    expect(job.errorMessage).toContain('Verbatim plagiarism unresolved');
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(40); // 4 per attempt x 10 attempts
    expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(10);
  });

  it('AI-hallmark hits keep the loop running past a passing score, with quoted spans + rule names in the feedback', async () => {
    // The EQ score passes and voice-match is clean — the banned phrase alone
    // must still trigger exactly one revision, with actionable feedback.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: draft('The bottom line is simple. Everything else here is ordinary original prose.'),
      reviseResults: [draft('A fully original rewrite with no banned phrases anywhere in it.')],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.rewriteCount).toBe(1);
    const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedbackArg).toContain('AI HALLMARKS');
    expect(feedbackArg).toContain('banned-phrase');
    expect(feedbackArg).toContain('the bottom line');
    // House rule: no em/en-dashes in model-facing feedback strings.
    expect(feedbackArg).not.toContain('—');
    expect(feedbackArg).not.toContain('–');
  });

  it('completes with a hallmark-fail hold when hallmark hits survive every repair', async () => {
    // The EQ score passes and voice-match is clean, but every attempt keeps
    // a banned phrase: after MAX_HALLMARK_REPAIRS (3) hallmark revisions the
    // loop gives up and the job completes with a 'hallmark-fail' hold — like
    // research-collapse, the text may be salvageable by a human, but it must
    // not ship until resolved.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: draft('The bottom line is simple. Everything else here is ordinary original prose.'),
      reviseResults: [
        draft('The bottom line is simple, still, after the first hallmark repair.'),
        draft('The bottom line is simple, still, after the second hallmark repair.'),
        draft('The bottom line is simple, still, after the third hallmark repair.'),
      ],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3); // the hallmark repair budget
    expect(job.holds).toContain('hallmark-fail');
    expect(job.holds).not.toContain('research-collapse');
    expect(job.warning ?? '').toContain('hallmark-fail');
  });

  it('passes brief-derived verifiedFacts and requiredSources through to the LLM port', async () => {
    const brief =
      'GTA 6 PC preload timing for Steam Deck verification.\n' +
      'FACT ANCHORS (verified against the Steam listing):\n' +
      '- VERIFIED — Pre-load opens 14 Nov 2026 at 09:00 PT. Source: https://store.example.com/gta6\n' +
      'External links (exact): https://support.example.com/faq\n' +
      '```';
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: draft('Pre-load opens 14 Nov 2026 on Steam, matching the brief.'),
    });

    await useCase.runAndWait('alex-rivera', 'pilot.example', brief);

    const request = jest.mocked(llm.draftArticle).mock.calls[0][0];
    // Every URL the brief lists, order-preserved, trailing period stripped.
    expect(request.requiredSources).toEqual(['https://store.example.com/gta6', 'https://support.example.com/faq']);
    // The fact-anchor bullet with its inline Source: citation stripped.
    expect(request.verifiedFacts).toEqual(['VERIFIED — Pre-load opens 14 Nov 2026 at 09:00 PT.']);
  });
  it('emits a technical-accuracy warning when absolute language survives every repair', async () => {
    // The Windows-11-class failure pattern: a how-to that says
    // "Settings > Update is the only route". The brief compliance
    // checker doesn't catch it (no date/price/quoted-phrase rule);
    // the technical-accuracy layer does. With enforcement, the loop
    // spends its repair budget against the hits; a body that STILL
    // fails afterwards surfaces the warning via this.logger.warn and
    // carries the 'technical-accuracy-fail' hold.
    const { useCase, logger } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: draft(
        'Microsoft confirmed the rollout. ' +
        'Open Settings > Update — the patch is the only way to install 24H2.',
      ),
      reviseResults: [
        draft('Open Settings > Update — the patch is still the only way to install 24H2.'),
        draft('Open Settings > Update — the patch remains the only way to install 24H2.'),
        draft('Open Settings > Update — the patch is truly the only way to install 24H2.'),
      ],
    });
    const topic =
      'Windows 11 24H2 deadline.\n' +
      'Key facts (pre-verified, use these):\n' +
      '- Home/Pro end 13 Oct 2026.\n' +
      '```';
    await useCase.runAndWait('alex-rivera', 'pilot.example', topic);
    // The deterministic layer should have surfaced a warning via the
    // fake logger. The message must contain the gate name and the
    // hit (absolute language + the word "only").
    const warnCalls = (logger.warn as jest.Mock).mock.calls;
    const allWarnings = warnCalls.map((c: unknown[]) => String((c[1] ?? c[0]) as string)).join('\n');
    expect(allWarnings).toMatch(/Technical accuracy gate/);
    expect(allWarnings).toMatch(/absolute-language/);
    expect(allWarnings).toMatch(/only/);
  });

  it('stays silent on the technical-accuracy gate when the body has no procedure sentences', async () => {
    // Plain prose (no procedure cue, no how-to section) should not
    // produce a warning — same "rulesParsed=0 → stay silent" rule
    // as the brief-compliance checker.
    const { useCase, logger } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: draft('Microsoft confirmed the rollout schedule today.'),
    });
    await useCase.runAndWait('alex-rivera', 'pilot.example', 'Windows 11 24H2 deadline.\n```');
    const warnCalls = (logger.warn as jest.Mock).mock.calls;
    const allWarnings = warnCalls.map((c: unknown[]) => String((c[1] ?? c[0]) as string)).join('\n');
    expect(allWarnings).not.toMatch(/Technical accuracy gate/);
  });

  it('technical-accuracy hits keep the loop running past a passing score, with the hits in the feedback', async () => {
    // The initial draft also fails the EQ threshold so the best-attempt pick
    // ships the repaired revision (the ranking scores/voice/plagiarism only,
    // same as the AI-hallmark gate). The absolute-language hit alone must
    // still trigger exactly one revision, with the deterministic gate
    // failures as numbered feedback items.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(50), articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: draft('Open Settings > Update and install 24H2 — the patch is the only way.'),
      reviseResults: [draft('Microsoft confirmed the rollout in a support document today.')],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.rewriteCount).toBe(1);
    expect(job.holds).not.toContain('technical-accuracy-fail');
    const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedbackArg).toContain('TECHNICAL ACCURACY');
    expect(feedbackArg).toContain('only');
    // The no-em/en-dash house rule on the gate's own block is asserted
    // directly in technical-accuracy.spec.ts; the joined feedback can
    // legitimately carry dashes from other pre-existing blocks.
  });

  it('completes with a technical-accuracy-fail hold when hits survive every repair', async () => {
    // The EQ score passes and voice-match is clean, but every attempt keeps
    // absolute language in a procedure sentence: after MAX_TECH_ACCURACY_REPAIRS
    // (3) gate revisions the loop gives up and the job completes with a
    // 'technical-accuracy-fail' hold — like hallmark-fail, the text may be
    // salvageable by a human, but it must not ship until resolved.
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: draft('Open Settings > Update and install 24H2 — the patch is the only way.'),
      reviseResults: [
        draft('Open Settings > Update and install 24H2 — still the only way after repair one.'),
        draft('Open Settings > Update and install 24H2 — still the only way after repair two.'),
        draft('Open Settings > Update and install 24H2 — still the only way after repair three.'),
      ],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3); // the gate repair budget
    expect(job.holds).toContain('technical-accuracy-fail');
    expect(job.holds).not.toContain('hallmark-fail');
    expect(job.warning ?? '').toContain('technical-accuracy-fail');
  });


  it('repairs a plagiarized sentence in place via repairSpans, clearing the gate without a rewrite', async () => {
    const copied = 'The trial ran for fourteen months across three sites.';
    const evidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
          'and recorded twelve adverse events, most of them minor.',
      },
    ];
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
      draftResult: { ...draft(`A frame before. ${copied} A frame after.`), searchEvidence: evidence },
    });
    llm.verifyClaims = jest.fn().mockResolvedValue({ verdicts: [], internalContradictions: [], misrepresentations: [] });
    llm.repairSpans = jest
      .fn()
      .mockResolvedValue({ repairs: [{ index: 0, replacement: 'Researchers tracked the work across three sites over fourteen months.' }] });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.rewriteCount).toBe(0);
    expect(job.body).toContain('Researchers tracked the work across three sites');
    expect(job.body).not.toContain('The trial ran for fourteen months');
    expect(job.plagiarism?.passed).toBe(true);
    expect(job.holds).toEqual([]);
    expect(job.warning ?? '').not.toContain('SPAN REPAIR');
  });

  it('holds the job with repair-failed when the model declines the repair (the rewrite loop still cleans the copy)', async () => {
    const copied = 'The trial ran for fourteen months across three sites.';
    const evidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
          'and recorded twelve adverse events, most of them minor.',
      },
    ];
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95), articleScore(95)],
      voiceMatchSequence: [okVoiceMatch(), okVoiceMatch()],
      draftResult: { ...draft(`A frame before. ${copied} A frame after.`), searchEvidence: evidence },
      reviseResults: [draft('a fully original revised body with no copied passages anywhere in it')],
    });
    llm.verifyClaims = jest.fn().mockResolvedValue({ verdicts: [], internalContradictions: [], misrepresentations: [] });
    // Model declines every unit: splice fails, the single repair batch is spent.
    llm.repairSpans = jest.fn().mockResolvedValue({ repairs: [] });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.plagiarism?.passed).toBe(true); // the rewrite loop cleaned it afterwards
    expect(job.holds).toContain('repair-failed');
    expect(job.holds).not.toContain('plagiarism-fail');
    expect(job.warning ?? '').toContain('SPAN REPAIR INCOMPLETE');
  });

  it('holds the job with fabricated-ledger-sources when the ledger cites a URL never retrieved this session', async () => {
    // Live shape: job b7daedde cited nintendo.com URLs the session never fetched.
    const fabricated = { ...draft('', ).claimLedger![0], source_url: 'https://never-fetched.example/story' };
    const { useCase } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: { ...draft('original body'), claimLedger: [fabricated] },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.holds).toContain('fabricated-ledger-sources');
    expect(job.holds).not.toContain('repair-failed');
    expect(job.warning ?? '').toContain('claim ledger failed validation');
  });

  it('surfaces brief-compliance violations as a report-only warning on the completed job', async () => {
    const brief =
      'Modern Warfare 4 launch facts.\n' +
      'Key facts (pre-verified, use these):\n' +
      '- Launches 23 Oct 2026 on PS5 and Xbox Series X|S.\n' +
      'Constraints (must follow):\n' +
      '- State the Game Pass status plainly as "not in Game Pass at launch".\n' +
      '```';
    // Body drops the launch date AND the required wording: both violations
    // must appear in the job warning (report-only, no hold).
    const { useCase } = buildUseCase({
      scores: [articleScore(95)],
      draftResult: { ...draft('Modern Warfare 4 is coming and nobody knows when.') },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', brief);

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.holds).toEqual([]);
    expect(job.warning ?? '').toContain('Brief compliance');
    expect(job.warning ?? '').toContain('2026-10-23');
    expect(job.warning ?? '').toContain('not in game pass at launch');
  });

  it('appends one regression-log entry at the terminal transition, and a log failure never fails the job', async () => {
    const { useCase } = buildUseCase({ scores: [articleScore(95)] });
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(appendRegressionEntry).toHaveBeenCalledTimes(1);
    const entry = jest.mocked(appendRegressionEntry).mock.calls[0][0];
    expect(entry).toMatchObject({
      jobId: job.jobId,
      status: DraftJobStatus.COMPLETED,
      site: 'pilot.example',
      writerSlug: 'alex-rivera',
      holds: [],
      rewriteCount: 0,
    });
    expect(entry.warningClasses).toEqual([]);

    // A log write failure must not fail or alter the job.
    jest.mocked(appendRegressionEntry).mockRejectedValueOnce(new Error('disk full'));
    const job2 = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(job2.status).toBe(DraftJobStatus.COMPLETED);
  });

  it('does not call reviseArticle on a draft that already clears the threshold on the first try', async () => {
    // Inverse-rewrite test — distinct from the no-calibration soft warning test we
    // replaced when the gate changed. The case the gate failure mode covers
    // (no threshold file => FAILED before any LLM call) is asserted in the new
    // dedicated DraftGateSiteThresholdUseCase test below.
    const { useCase, llm } = buildUseCase({ scores: [articleScore(95)] });
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.rewriteCount).toBe(0);
    expect(job.scoreHistory).toHaveLength(1);
  });

  it('does not call reviseArticle when the first draft already clears the threshold', async () => {
    const { useCase, llm } = buildUseCase({ scores: [articleScore(95)] });
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.rewriteCount).toBe(0);
  });

  describe('absence-claim sweep (fabricated negatives, live iOS 27.2 failure 2026-11)', () => {
    const absenceBody = 'Apple has not confirmed a release date for iOS 27.2. The rest of the article body.';
    const contradictionReply = {
      text: JSON.stringify({
        contradictions: [
          {
            claim: 'Apple has not confirmed a release date for iOS 27.2.',
            quote: 'iOS 27.2 releases on 26 October 2026',
            url: 'https://example.com/ios',
          },
        ],
      }),
      usage: { inputTokens: 0, outputTokens: 0 },
    };

    it('keeps the loop running past a passing score when the evidence contradicts an absence claim, with quoted feedback', async () => {
      // The iOS 27.2 failure: a topic-only draft asserted "no confirmed
      // release date" weeks after release and EVERY gate passed. A
      // contradiction found by the sweep must force a revision even when
      // the EQ score and voice match are clean.
      const completeText = jest.fn().mockResolvedValue(contradictionReply);
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95), articleScore(98)], // revision out-scores the original so the clean attempt wins
        draftResult: draft(absenceBody),
        reviseResults: [draft('iOS 27.2 released on 26 October 2026, per the evidence.')],
        completeText,
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(completeText).toHaveBeenCalled();
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      expect(feedbackArg).toContain('ABSENCE CLAIMS CONTRADICTED');
      expect(feedbackArg).toContain('iOS 27.2 releases on 26 October 2026');
      expect(feedbackArg).toContain('https://example.com/ios');
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.holds).toEqual([]);
    });

    it('completes with an absence-claim-fabrication hold when contradictions survive the revision budget', async () => {
      const completeText = jest.fn().mockResolvedValue(contradictionReply);
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftResult: draft(absenceBody),
        // Every revision still carries the fabricated negative.
        reviseResults: [draft(absenceBody), draft(absenceBody), draft(absenceBody)],
        completeText,
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalled();
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.holds).toContain('absence-claim-fabrication');
      expect(job.warning ?? '').toContain('ABSENCE CLAIMS CONTRADICTED');
    });

    it('skips the sweep entirely when research collapsed (zero evidence)', async () => {
      const completeText = jest.fn().mockResolvedValue(contradictionReply);
      const { useCase, llm } = buildUseCase({
        draftResult: { ...draft(absenceBody), sources: [], searchEvidence: [] },
        completeText,
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(completeText).not.toHaveBeenCalled();
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
      expect(job.holds).toContain('research-collapse');
      expect(job.holds).not.toContain('absence-claim-fabrication');
    });

    it('runs clean when the judge finds no contradiction', async () => {
      const completeText = jest.fn().mockResolvedValue({
        text: '{"contradictions":[]}',
        usage: { inputTokens: 0, outputTokens: 0 },
      });
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftResult: draft(absenceBody),
        completeText,
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(completeText).toHaveBeenCalled();
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.holds).toEqual([]);
    });
  });

  describe('ship manifest (disk artifact at the terminal transition)', () => {
    it('writes a manifest carrying the final verdicts when the job completes', async () => {
      const { useCase } = buildUseCase({ scores: [articleScore(95)] });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(job.status).toBe(DraftJobStatus.COMPLETED);

      expect(jest.mocked(writeShipManifest)).toHaveBeenCalledTimes(1);
      const written = jest.mocked(writeShipManifest).mock.calls[0][0];
      expect(written.jobId).toBe(job.jobId);
      expect(written.status).toBe(DraftJobStatus.COMPLETED);
      // Request context persisted at the first transition so the manifest
      // gets it without re-plumbing.
      expect(written.writerSlug).toBe('alex-rivera');
      expect(written.site).toBe('pilot.example');
      expect(written.topic).toBe('topic');
      // Final plagiarism verdict travels with the job for the manifest.
      expect(written.plagiarism).toEqual({ passed: true, spans: 0 });
      expect(written.completedAt).not.toBeNull();
      expect(written.body).toBe(job.body);
    });

    it('writes a frontmatter-only manifest when the job fails', async () => {
      const { useCase } = buildUseCase({ scores: [articleScore(95)], scoreError: new Error('judge call exploded') });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(job.status).toBe(DraftJobStatus.FAILED);

      expect(jest.mocked(writeShipManifest)).toHaveBeenCalledTimes(1);
      const written = jest.mocked(writeShipManifest).mock.calls[0][0];
      expect(written.status).toBe(DraftJobStatus.FAILED);
      // The never-fail loop retried the pipeline to the MAX_JOB_ATTEMPTS
      // backstop; the terminal error message still names the root cause.
      expect(written.errorMessage).toContain('judge call exploded');
      expect(written.writerSlug).toBe('alex-rivera');
      expect(written.body).toBeNull();
    });

    it('a manifest write failure never changes the job outcome', async () => {
      jest.mocked(writeShipManifest).mockRejectedValueOnce(new Error('disk full'));
      const { useCase } = buildUseCase({ scores: [articleScore(95)] });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      // COMPLETED stays COMPLETED — the draft is the source of truth, the
      // manifest is a convenience artifact.
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(writeShipManifest)).toHaveBeenCalledTimes(1);
    });
  });

  describe('plagiarism gate (verbatim overlap with search evidence)', () => {
    const evidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
          'and recorded twelve adverse events, most of them minor.',
      },
    ];

    it('forces a rewrite on verbatim copying even when EQ score and voice-match both pass', async () => {
      const copied =
        'Original framing before the copy. The trial ran for fourteen months across three sites. Original after.';
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95), articleScore(95)],
        voiceMatchSequence: [okVoiceMatch(), okVoiceMatch()],
        draftResult: { ...draft(copied), searchEvidence: evidence },
        reviseResults: [draft('a fully original revised body with no copied passages anywhere in it')],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      expect(job.rewriteCount).toBe(1);
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      expect(feedbackArg).toContain('PLAGIARISM');
      expect(feedbackArg).toContain('https://example.com/study');
    });

    it('does not rewrite a clean draft that happens to have search evidence', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: {
          ...draft('entirely original prose that shares no eight word run with the evidence snippet'),
          searchEvidence: evidence,
        },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
      expect(job.rewriteCount).toBe(0);
    });

    it('picks the clean rewrite over the copied original', async () => {
      const copied =
        'Original framing before the copy. The trial ran for fourteen months across three sites. Original after.';
      const { useCase } = buildUseCase({
        scores: [articleScore(95), articleScore(95)],
        voiceMatchSequence: [okVoiceMatch(), okVoiceMatch()],
        draftResult: { ...draft(copied), searchEvidence: evidence },
        reviseResults: [draft('a fully original revised body with no copied passages anywhere in it')],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(job.body).not.toContain('The trial ran for fourteen months');
      expect(job.rewriteCount).toBe(1);
    });

    it('carries the initial draft evidence into every check — a revise result with no searchEvidence of its own is still checked against the original copy surface', async () => {
      const copied =
        'Original framing before the copy. The trial ran for fourteen months across three sites. Original after.';
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95), articleScore(95)],
        voiceMatchSequence: [okVoiceMatch(), okVoiceMatch()],
        draftResult: { ...draft(copied), searchEvidence: evidence },
        // Realistic adapter shape: revise results carry NO searchEvidence —
        // before the fix the gate saw empty evidence here and trivially passed.
        reviseResults: [{ ...draft('another body that still copies the trial ran for fourteen months across three sites verbatim') }],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      // Second attempt still copies — carried evidence must catch it and
      // force the loop to keep going instead of passing vacuously.
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(2);
      expect(jest.mocked(llm.reviseArticle).mock.calls[1][2]).toContain('PLAGIARISM');
      // ...and the job must not ship the copied attempt.
      expect(job.body).not.toContain('the trial ran for fourteen months across three sites verbatim');
    });

    it('unions evidence a revision newly fetches — a revise that runs web_search and copies from the NEW source is flagged and rewritten again', async () => {
      // Round-2 hole in carried-only evidence: the first revise did its own
      // web_search and copied from a source the initial draft never saw.
      // Checking only the original evidence let that copy escape the gate.
      const newEvidence = [
        {
          url: 'https://new-study.example/paper',
          content:
            'Housing starts fell for a third straight month as mortgage rates stayed elevated through the spring selling season',
        },
      ];
      const copiedFromNew =
        'Fresh opening words here. Housing starts fell for a third straight month as mortgage rates stayed elevated. Closing words.';
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['EDITORIAL']), articleScore(95), articleScore(95)],
        voiceMatchSequence: [okVoiceMatch(), okVoiceMatch(), okVoiceMatch()],
        draftResult: {
          ...draft('an entirely original first draft that matches nothing in either evidence set'),
          searchEvidence: evidence,
        },
        reviseResults: [
          { ...draft(copiedFromNew), searchEvidence: newEvidence },
          draft('a second revision written in fresh original words with no copied passages at all'),
        ],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      // The unioned evidence caught the copy from the newly fetched source:
      // another rewrite fired, with plagiarism feedback naming the new URL.
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(2);
      expect(jest.mocked(llm.reviseArticle).mock.calls[1][2]).toContain('PLAGIARISM');
      expect(jest.mocked(llm.reviseArticle).mock.calls[1][2]).toContain('https://new-study.example/paper');
      expect(job.body).toBe('a second revision written in fresh original words with no copied passages at all');
      expect(job.rewriteCount).toBe(2);
    });

    it('re-runs the plagiarism gate on the WINNING attempt, not the last one — a plagiarized final attempt that loses the pick must not taint the final verdict', async () => {
      const copied =
        'Original framing before the copy. The trial ran for fourteen months across three sites. Original after.';
      const cleanOriginal =
        'an entirely original first draft that shares no eight word run with the evidence snippet at all';
      const { useCase, logger } = buildUseCase({
        // Attempt 0 fails an EQ category floor (95 overall but EDITORIAL at
        // 20 -> verdict fails); the plagiarized rewrite passes EQ. Neither
        // dominates on gates cleared, so the pick falls through to
        // overallScore and re-selects attempt 0 over the final attempt.
        scores: [articleScore(95, ['EDITORIAL']), articleScore(90), articleScore(50, ['EDITORIAL'])],
        voiceMatchSequence: [okVoiceMatch(), okVoiceMatch(), okVoiceMatch()],
        draftResult: { ...draft(cleanOriginal), searchEvidence: evidence },
        reviseResults: [{ ...draft(copied) }, draft('a final clean attempt that scores worse than the original')],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.body).toBe(cleanOriginal);
      // The final gate ran against the WINNER's body: the job still fails
      // the EQ floor (that warning is legitimate), but the plagiarized last
      // attempt must contribute plagiarismSpans: 0 — with the last attempt's
      // body re-checked instead, this was 1 and the job looked like it
      // shipped verbatim copy.
      const stillFailing = jest
        .mocked(logger.warn)
        .mock.calls.filter((call) => typeof call[1] === 'string' && /Still failing/.test(call[1]));
      expect(stillFailing).toHaveLength(1);
      expect(stillFailing[0][0]).toMatchObject({ plagiarismSpans: 0 });
    });
  });

  describe('evidence grounding check (deterministic, report-only)', () => {
    const evidence = [
      {
        url: 'https://example.com/study',
        content: 'The trial ran for fourteen months across three sites with 267 participants.',
      },
    ];

    it('surfaces a warning naming the fabricated URL when the draft cites a link absent from retrieved evidence (the T04 failure class)', async () => {
      const bodyWithFabricatedLink =
        'An original body with no copied run at all, citing ' +
        '[the release](https://www.businesswire.com/news/home/20260624896565/en/Fake-ID) for the claim.';
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft(bodyWithFabricatedLink), searchEvidence: evidence },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toContain('Grounding check');
      expect(job.warning).toContain('not found in retrieved research');
      expect(job.warning).toContain('https://www.businesswire.com/news/home/20260624896565/en/Fake-ID');
      // Report-only: it must NOT trigger a rewrite or fail the job.
      expect(job.rewriteCount).toBe(0);
    });

    it('adds no grounding warning when every cited link came from the retrieved evidence', async () => {
      const body =
        'An original body citing [the study](https://example.com/study) about 267 participants.';
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft(body), searchEvidence: evidence },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toBeNull();
    });

    it('flags numbers absent from every evidence snippet as verify-before-shipping', async () => {
      const body =
        'An original body citing [the study](https://example.com/study) with 267 participants and 41 adverse events.';
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft(body), searchEvidence: evidence },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.warning).toContain('41');
      expect(job.warning).toContain('verify against sources');
    });
  });

  describe('repetition check (deterministic, report-only)', () => {
    it('surfaces a warning when the draft repeats an 8-word hedge shingle 3+ times, without triggering a rewrite', async () => {
      const hedge = 'Rockstar has not confirmed an official unlock time for the game';
      const body =
        'An original body about store listings. ' +
        Array.from({ length: 3 }, () => `${hedge}, per the reporting above.`).join(' ');
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft(body), searchEvidence: [{ url: 'https://example.com/a', content: 'unrelated' }] },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toContain('Repetition check');
      expect(job.warning).toContain('hedging/padding');
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    });
  });

  describe('Layer-3 fact-check pass (LLM, report-only, best-effort)', () => {
    const evidence = [{ url: 'https://example.com/study', content: 'The UK unlocks at 00:00 GMT with Ireland.' }];

    it('surfaces contradicted claims from the verifier as a job warning, adding its usage to the job total', async () => {
      const body = 'An original body claiming the UK is among the earliest regions to unlock.';
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft(body), searchEvidence: evidence },
      });
      llm.verifyClaims = jest.fn().mockResolvedValue({
        verdicts: [
          { claim: 'the UK is among the earliest regions', verdict: 'contradicted', evidenceUrl: 'https://example.com/study' },
          { claim: 'the date is November 19', verdict: 'supported', evidenceUrl: 'https://example.com/study' },
        ],
        internalContradictions: [],
        misrepresentations: [],
        usage: { inputTokens: 100, outputTokens: 50 },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toContain('Fact-check pass');
      expect(job.warning).toContain('CONTRADICTED');
      expect(job.warning).toContain('the UK is among the earliest regions');
      expect(job.usage).toMatchObject({ inputTokens: 100, outputTokens: 50 });
    });

    it('completes silently when the port implements no verifyClaims (legacy adapters/mocks)', async () => {
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft('an original body with no issues'), searchEvidence: evidence },
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toBeNull();
    });

    it('a verifier failure never fails the job — it logs and continues without the warning', async () => {
      const { useCase, llm, logger } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: { ...draft('an original body with no issues'), searchEvidence: evidence },
      });
      llm.verifyClaims = jest.fn().mockRejectedValue(new Error('provider exploded'));

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toBeNull();
      const verifyFailureLogs = jest
        .mocked(logger.warn)
        .mock.calls.filter((call) => typeof call[1] === 'string' && /Claim-verification pass failed/.test(call[1]));
      expect(verifyFailureLogs).toHaveLength(1);
    });
  });

  describe('per-claim verifier feedback in the rewrite loop (Phase 4)', () => {
    const ledger = [
      {
        id: 'c1',
        claim: 'The delay is 2 months.',
        source_url: 'https://example.com/study',
        tier: 'primary' as const,
        source_date: null,
        derived: false,
        quote: 'The studio confirmed the delay is 2 months.',
        status: 'reported' as const,
      },
    ];
    const evidence = [{ url: 'https://example.com/study', content: 'The delay is 2 months, the studio confirmed.' }];

    it('turns failed verdicts into targeted feedback for the next rewrite — injected exactly once, with the ledger passed inline', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['ACCURACY']), articleScore(40, ['ACCURACY']), articleScore(90)],
        draftResult: { ...draft('first body'), searchEvidence: evidence, claimLedger: ledger },
      });
      llm.verifyClaims = jest.fn().mockResolvedValue({
        verdicts: [
          { claim: 'the delay is 4 months', verdict: 'contradicted', evidenceUrl: 'https://example.com/study', note: 'source says 2 months' },
          { claim: 'the game still ships this year', verdict: 'supported', evidenceUrl: 'https://example.com/study' },
        ],
        internalContradictions: [],
        misrepresentations: [],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(2);
      const firstFeedback = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      expect(firstFeedback).toContain('FACT-CHECK (independent verifier)');
      expect(firstFeedback).toContain('[contradicted] "the delay is 4 months"');
      expect(firstFeedback).toContain('https://example.com/study');
      // Supported claims are not rewrite material — the feedback is targeted.
      expect(firstFeedback).not.toContain('the game still ships this year');
      // Capped at one injection: the second iteration keeps its original feedback only.
      const secondFeedback = jest.mocked(llm.reviseArticle).mock.calls[1][2];
      expect(secondFeedback).not.toContain('FACT-CHECK (independent verifier)');
      // One in-loop consult for feedback + the final report-only pass.
      expect(jest.mocked(llm.verifyClaims)).toHaveBeenCalledTimes(2);
      // The verifier received the claim ledger inline (fresh-context independence
      // is the adapter's job; the use case's contract is body + ledger + evidence).
      // Round-2: the ledger arrives tier-corrected by the domain allowlist —
      // example.com is unlisted, so the model's "primary" became "aggregator".
      expect(jest.mocked(llm.verifyClaims).mock.calls[0][1]).toEqual([{ ...ledger[0], tier: 'aggregator' }]);
      // arrayContaining, not toEqual: jest keeps the evidence array by
      // REFERENCE in the call record, and later rewrite passes union new
      // snippets into the same array before this assertion runs.
      expect(jest.mocked(llm.verifyClaims).mock.calls[0][2]).toEqual(expect.arrayContaining(evidence));
    });

    it('prefers the tagged body (inline [cN] claim tags) for the verifier when the adapter provides one', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['ACCURACY']), articleScore(90)],
        draftResult: {
          ...draft('first body'),
          taggedBody: 'first body. [c1]',
          searchEvidence: evidence,
          claimLedger: ledger,
        },
      });
      llm.verifyClaims = jest.fn().mockResolvedValue({
        verdicts: [{ claim: 'The delay is 2 months.', verdict: 'supported', evidenceUrl: 'https://example.com/study' }],
        internalContradictions: [],
        misrepresentations: [],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.verifyClaims).mock.calls[0][0]).toBe('first body. [c1]');
    });

    it('adds no claim feedback when the verifier supports every claim', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['ACCURACY']), articleScore(90)],
        draftResult: { ...draft('first body'), searchEvidence: evidence, claimLedger: ledger },
      });
      llm.verifyClaims = jest.fn().mockResolvedValue({
        verdicts: [{ claim: 'the delay is 2 months', verdict: 'supported', evidenceUrl: 'https://example.com/study' }],
        internalContradictions: [],
        misrepresentations: [],
      });

      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      expect(jest.mocked(llm.reviseArticle).mock.calls[0][2]).not.toContain('FACT-CHECK (independent verifier)');
    });

    it('an in-loop verifier failure never fails the job or blocks the rewrite', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['ACCURACY']), articleScore(90)],
        draftResult: { ...draft('first body'), searchEvidence: evidence, claimLedger: ledger },
      });
      llm.verifyClaims = jest.fn().mockRejectedValue(new Error('provider exploded'));

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      expect(jest.mocked(llm.reviseArticle).mock.calls[0][2]).not.toContain('FACT-CHECK (independent verifier)');
    });
  });

  describe('consistency check (deterministic, report-only)', () => {
    it('surfaces a warning when the body states a number found in neither the ledger nor the evidence — without triggering a rewrite', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: {
          ...draft('The premium edition costs $129.99 at launch, per the listing.'),
          searchEvidence: [{ url: 'https://example.com/a', content: 'The standard edition is priced normally.' }],
        },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.warning).toContain('Consistency check');
      expect(job.warning).toContain('129.99');
      // Report-only: it must NOT trigger a rewrite or fail the job.
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
      expect(job.rewriteCount).toBe(0);
    });

    it('stays silent when the body numbers are grounded in the evidence', async () => {
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        voiceMatchSequence: [okVoiceMatch()],
        draftResult: {
          ...draft('The trial tracked 267 participants across three sites.'),
          searchEvidence: [
            { url: 'https://example.com/study', content: 'The trial ran for fourteen months across three sites with 267 participants.' },
          ],
        },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.warning).toBeNull();
    });
  });

  it('revises exactly once and stops early once the revised draft clears the threshold', async () => {
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(50, ['SOURCES_EVIDENCE']), articleScore(90)],
    });
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    expect(job.rewriteCount).toBe(1);
    expect(job.scoreHistory).toHaveLength(2);
    expect(job.scoreHistory[0].overallScore).toBe(50);
    expect(job.scoreHistory[1].overallScore).toBe(90);
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    // The feedback passed to reviseArticle should name the real failed category.
    const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedbackArg).toContain('SOURCES_EVIDENCE');
  });

  it('caps at exactly 3 rewrites and still completes (not FAILED) even if every attempt keeps failing', async () => {
    const alwaysFailing = Array.from({ length: 5 }, () => articleScore(30, ['EDITORIAL']));
    const { useCase, llm } = buildUseCase({ scores: alwaysFailing });
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3);
    expect(job.rewriteCount).toBe(3);
    expect(job.scoreHistory).toHaveLength(4); // original + 3 rewrites
    expect(job.status).toBe(DraftJobStatus.COMPLETED); // completes with the best attempt, doesn't fail the whole job
  });

  it('passes the CURRENT (most recently revised) article into each successive reviseArticle call, not the original', async () => {
    const revised1 = draft('revised-once');
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(30, ['EDITORIAL']), articleScore(40, ['EDITORIAL']), articleScore(90)],
      reviseResults: [revised1],
    });
    await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(2);
    // Second revise call's `current` article argument should be the result of the FIRST revise, not the original draft.
    const secondCallCurrentArg = jest.mocked(llm.reviseArticle).mock.calls[1][1];
    expect(secondCallCurrentArg.body).toBe('revised-once');
  });

  it('stops rewriting early once maxBudgetUsd is reached, even though rewriteCount has not hit the 3-attempt cap', async () => {
    const expensiveRevise = { ...draft('revised-once'), usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 } };
    const alwaysFailing = Array.from({ length: 5 }, () => articleScore(30, ['EDITORIAL']));
    const { useCase, llm } = buildUseCase({ scores: alwaysFailing, reviseResults: [expensiveRevise, expensiveRevise, expensiveRevise] });

    // claude-sonnet-5 is $2/$10 per MTok -> one revise call above costs $2 + $10 = $12, already over this cap.
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', 10);

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    expect(job.rewriteCount).toBe(1);
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toMatch(/budget cap/);
  });

  it('does not budget-cap when maxBudgetUsd is omitted, even with real per-call cost', async () => {
    const expensiveRevise = { ...draft('revised-once'), usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 } };
    const alwaysFailing = Array.from({ length: 5 }, () => articleScore(30, ['EDITORIAL']));
    const { useCase, llm } = buildUseCase({ scores: alwaysFailing, reviseResults: [expensiveRevise, expensiveRevise, expensiveRevise] });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3);
    expect(job.rewriteCount).toBe(3);
    expect(job.warning).toBeNull();
  });

  it('rewrites when voice drift is flagged even though the EQ score already passes — a drift-only defect must not ship unchanged', async () => {
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)], // passes cleanly every time — EQ alone would never trigger a rewrite here
      voiceMatchSequence: [flaggedVoiceMatch(), okVoiceMatch()], // flagged on the original draft, ok after the one revise
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    expect(job.rewriteCount).toBe(1);
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.voiceMatch?.driftStatus).toBe('ok');
    // The trend across attempts must be visible, not just the final verdict.
    expect(job.voiceMatchHistory).toHaveLength(2);
    expect(job.voiceMatchHistory[0].driftStatus).toBe('flagged');
    expect(job.voiceMatchHistory[1].driftStatus).toBe('ok');
    // The feedback handed to the one revise call must actually name the real drift detail.
    const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedbackArg).toContain('Voice drift flagged');
    expect(feedbackArg).toContain('meanParagraphLength');
  });

  it('does not rewrite at all when both the EQ score passes and voice drift is not flagged', async () => {
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [okVoiceMatch()],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.rewriteCount).toBe(0);
  });

  it('keeps rewriting up to the 3-attempt cap if voice drift never clears, even though the EQ score always passes', async () => {
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      voiceMatchSequence: [flaggedVoiceMatch(), flaggedVoiceMatch(), flaggedVoiceMatch(), flaggedVoiceMatch()],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3);
    expect(job.rewriteCount).toBe(3);
    expect(job.status).toBe(DraftJobStatus.COMPLETED); // best-effort completion, not a failure
    expect(job.voiceMatch?.driftStatus).toBe('flagged');
    // original + 3 rewrites, same convention as scoreHistory.
    expect(job.voiceMatchHistory).toHaveLength(4);
  });

  it('preserves real token usage already spent when the job fails partway through, instead of silently reporting $0', async () => {
    const { useCase } = buildUseCase({
      draftUsage: { inputTokens: 1000, outputTokens: 500 },
      scoreError: new Error('scoring blew up mid-pipeline'),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.FAILED);
    expect(job.errorMessage).toContain('scoring blew up mid-pipeline');
    // The never-fail loop retried the pipeline 10 times (the backstop);
    // each attempt's real draft-call spend accumulates on the job: 10 x
    // (1000 in / 500 out). A failed job must report what it actually spent,
    // not just the last attempt's usage.
    expect(job.usage).toEqual({ inputTokens: 10000, outputTokens: 5000 });
    // Two step-restarts of the scoring step per attempt x 10 attempts.
    expect(job.restartCount).toBe(20);
  });

  it('reports zero usage (not undefined/crash) when the job fails before any real LLM call completes', async () => {
    const config: Pick<AppConfigService, 'llmProvider' | 'anthropic'> = {
      llmProvider: 'anthropic',
      anthropic: { apiKey: undefined, model: 'claude-sonnet-5', baseUrl: undefined },
    };
    const brokenUseCase = new DraftArticleUseCase(
      { execute: jest.fn().mockRejectedValue(new Error('persona lookup failed')) } as unknown as GetWriterPersonaUseCase,
      { draftArticle: jest.fn(), judgeArticle: jest.fn(), reviseArticle: jest.fn() },
      { scoreArticle: jest.fn() },
      { execute: jest.fn() },
      /* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- @Injectable() class types carry private props the {execute}-only stub can't satisfy */
      { execute: jest.fn().mockRejectedValue(new Error('gateSiteThreshold should not fire here')) } as unknown as DraftGateSiteThresholdUseCase,
      { execute: jest.fn().mockResolvedValue({ status: 'pass' }) } as unknown as DraftGatePersonaCollapseUseCase,
      /* eslint-enable @typescript-eslint/no-unnecessary-type-assertion */
      new DraftJobStore(),
      config as AppConfigService,
      fakeLogger(),
    );

    const job = await brokenUseCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.FAILED);
    // A GENERIC persona error (not one of the fail-fast classes) is retried
    // at job level up to the backstop; the terminal message still names it.
    expect(job.errorMessage).toContain('persona lookup failed');
    expect(job.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  // ---- Pre-flight gates (added 2026-08) ----

  it('FAILS the whole job with WriterNoSiteThresholdError before any LLM call when no calibrated threshold file exists', async () => {
    // Simulate the no-calibration real-world state for a freshly-onboarded site.
    // The real DraftGateSiteThresholdUseCase delegates to GetSiteThresholdUseCase
    // and throws WriterNoSiteThresholdError on null; here we inject that exact
    // throw via the override so we exercise the same code path without mocking more.
    const { WriterNoSiteThresholdError } = await import('../../../scoring/domain/errors/writer-no-site-threshold.error');
    const { useCase, llm } = buildUseCase({
      threshold,
      gateSiteThresholdOverride: () => {
        throw new WriterNoSiteThresholdError('pilot.example');
      },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.FAILED);
    expect(job.errorMessage).toContain('eq-ce calibrate-threshold');
    expect(job.errorMessage).toContain('pilot.example');
    // Hard gate — no LLM money burned on a blocked draft.
    expect(jest.mocked(llm.draftArticle)).not.toHaveBeenCalled();
    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('does NOT fail on persona-collapse when the verdict file is missing (unchecked); proceeds with no warning', async () => {
    // Site has no persona-collapse verdicts yet (operator hasn't run the check).
    // Drafting must still proceed — only the warning field surfaces the missing state,
    // and only when state === 'warn'.
    const { useCase } = buildUseCase({
      threshold,
      gatePersonaCollapseReturn: { status: 'unchecked' },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toBeNull();
  });

  it('does NOT fail on persona-collapse when the writer is NOT in any flagged pair (pass); warning stays null', async () => {
    const { useCase } = buildUseCase({
      threshold,
      gatePersonaCollapseReturn: { status: 'pass' },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toBeNull();
  });

  it('surfaces persona-collapse guard verdict as a warning on DraftJob, but still drafts (informational, not a block)', async () => {
    // Design contract: persona-collapse sets DraftJob.warning but never throws.
    // Draft proceeds; voice-match + EQ + rewrite loop all run normally.
    const { useCase, llm } = buildUseCase({
      threshold,
      gatePersonaCollapseReturn: {
        status: 'warn',
        message:
          'Persona-collapse guard flagged this site: writer "alex-rivera" is statistically paired with "twin". ' +
          "Drafts for this writer will proceed, but downstream editorial review may not distinguish them from their twin.",
        pairedWith: ['twin'],
      },
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toContain('Persona-collapse guard flagged');
    expect(job.warning).toContain('twin');
    expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(1);
    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
  });

  it('completes and surfaces a small-sample calibration warning when the site threshold is lowConfidence (informational, not a block)', async () => {
    // Fresh-site provision: a threshold calibrated from 5-14 real articles is
    // flagged lowConfidence. Drafting must still proceed — the signal lands on
    // DraftJob.warning, same channel as the persona-collapse warning.
    const { useCase, llm } = buildUseCase({
      threshold: { ...threshold, sampleSize: 6, lowConfidence: true },
      scores: [articleScore(95)],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toContain('calibrated from a small sample (6 articles < 15)');
    expect(job.warning).toContain('re-run Calibrate Site Threshold');
    expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(1);
  });

  it('adds no small-sample warning when the site threshold is full-confidence', async () => {
    const { useCase } = buildUseCase({ scores: [articleScore(95)] }); // default threshold: sampleSize 20, no lowConfidence
    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.warning).toBeNull();
  });

  describe('AI-hallmarks cadence pass-bar (Ticket 9)', () => {
    // Ticket 9 covers the end-to-end pipeline behavior when the
    // cadence pass-bar fails. We don't fire a real LLM — we mock
    // LlmPort.reviseArticle so we can assert:
    //   1. A failed pass-bar triggers a rewrite (just like a failed
    //      category score does).
    //   2. The rewrite feedback surfaces the specific cadence rule
    //      violation, not a generic "score is low" message.
    //   3. The rewrite stops when a subsequent attempt passes the
    //      pass-bar (overallScore returns to non-zero, verdict.passes
    //      is true).
    //   4. If every rewrite keeps failing, the loop hits the 3-attempt
    //      cap and completes with the best attempt.

    const uniformParagraphsFailure = (): ArticleScore['passBarResult'] => ({
      pass: false,
      failures: [{
        metric: 'paragraph_balance_cv',
        reason: 'Paragraph lengths are too uniform (CV = 0.05, target [0.3, 0.7]). Vary them.',
        observedValue: 0.05,
      }],
      missingMetrics: [],
    });

    const sentenceLengthFailure = (): ArticleScore['passBarResult'] => ({
      pass: false,
      failures: [{
        metric: 'average_sentence_length',
        reason: 'Sentences are too long on average (32.5 words, target [12, 20]). Break them up.',
        observedValue: 32.5,
      }],
      missingMetrics: [],
    });

    const multiFailure = (): ArticleScore['passBarResult'] => ({
      pass: false,
      failures: [
        {
          metric: 'paragraph_balance_cv',
          reason: 'Paragraph lengths are too uniform (CV = 0.05, target [0.3, 0.7]).',
          observedValue: 0.05,
        },
        {
          metric: 'average_sentence_length',
          reason: 'Sentences are too long (32.5 words, target [12, 20]).',
          observedValue: 32.5,
        },
        {
          metric: 'average_paragraph_length',
          reason: 'Paragraphs are too long (180 words, target [40, 80]).',
          observedValue: 180,
        },
      ],
      missingMetrics: [],
    });

    it('triggers a rewrite when the pass-bar fails on the first draft (single-rule violation)', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        // First score fails the pass-bar; second passes.
        scores: [
          articleScoreWithPassBar(uniformParagraphsFailure()),
          articleScore(90),
        ],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      expect(job.rewriteCount).toBe(1);
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.scoreHistory).toHaveLength(2);
      expect(job.scoreHistory[0].passBarResult.pass).toBe(false);
      expect(job.scoreHistory[1].passBarResult.pass).toBe(true);
      // The best-attempt result should be the FINAL one (post-rewrite), not the original.
      expect(job.score?.overallScore).toBe(90);
    });

    it('rewrite feedback names the specific cadence rule that failed (not generic)', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        scores: [
          articleScoreWithPassBar(sentenceLengthFailure()),
          articleScore(90),
        ],
      });
      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      // The cadence pass-bar section appears in the feedback (see rewrite-feedback.ts).
      // It contains the human-readable reason text (target range + actionable fix),
      // NOT the bare metric key — by design, the operator-facing wording is
      // calibrated for the LLM to act on without re-parsing metric names.
      expect(feedbackArg).toContain('Cadence pass-bar FAILED');
      expect(feedbackArg).toContain('Sentences are too long');
      expect(feedbackArg).toContain('[12, 20]');
      expect(feedbackArg).toContain('Break');
    });

    it('reports every cadence violation in the feedback, not just the first (multi-rule)', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        scores: [
          articleScoreWithPassBar(multiFailure()),
          articleScore(90),
        ],
      });
      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      // Singular/plural header check: 3 rules -> "3 rules violated"
      expect(feedbackArg).toContain('3 rules violated');
      // Each rule's reason text is included verbatim:
      expect(feedbackArg).toContain('Paragraph lengths are too uniform');
      expect(feedbackArg).toContain('Sentences are too long');
      expect(feedbackArg).toContain('Paragraphs are too long');
      // Target ranges from each rule:
      expect(feedbackArg).toContain('[0.3, 0.7]');
      expect(feedbackArg).toContain('[40, 80]');
    });

    // ZIN-5218: editor-submitted feedback (from submitEditorFeedback) flows into
    // the rewrite-loop feedback string when a draft is re-run with it.
    it('passes editorGuidance into the reviseArticle feedback when provided', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        scores: [articleScoreWithPassBar(sentenceLengthFailure()), articleScore(90)],
      });
      const editorGuidance = {
        flaggedCategories: ['tone', 'structure'] as const,
        voiceVerdict: 'fail' as const,
        note: 'Lead with something punchier, not a generic definition.',
      };
      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, editorGuidance);

      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      expect(feedbackArg).toContain("EDITOR GUIDANCE (from the editor's review of the previous draft):");
      expect(feedbackArg).toContain('Flagged categories: tone, structure');
      expect(feedbackArg).toContain('Voice verdict: fail');
      expect(feedbackArg).toContain("Editor's note: Lead with something punchier");
      // The load-bearing priority statement (editor supersedes auto-detector).
      expect(feedbackArg).toContain("FOLLOW THE EDITOR'S");
    });

    it('omits the editor-guidance section when no editorGuidance is passed (back-compat)', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        scores: [articleScoreWithPassBar(sentenceLengthFailure()), articleScore(90)],
      });
      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      expect(feedbackArg).not.toContain('EDITOR GUIDANCE');
      // The cadence section is still emitted (proves back-compat, not broken plumbing).
      expect(feedbackArg).toContain('Cadence pass-bar FAILED');
    });

    it('editorGuidance section appears AFTER auto-detected cadence/EQ sections', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        // Multi-rule pass-bar failure ensures BOTH cadence AND EQ sections appear.
        scores: [articleScoreWithPassBar(multiFailure()), articleScore(90)],
      });
      const editorGuidance = {
        flaggedCategories: ['tone'] as const,
        voiceVerdict: 'fail' as const,
        note: 'Try a different angle.',
      };
      await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, editorGuidance);

      const feedbackArg = jest.mocked(llm.reviseArticle).mock.calls[0][2];
      const cadenceIdx = feedbackArg.indexOf('Cadence pass-bar FAILED');
      const editorIdx = feedbackArg.indexOf('EDITOR GUIDANCE');
      expect(cadenceIdx).toBeGreaterThan(-1);
      expect(editorIdx).toBeGreaterThan(-1);
      expect(editorIdx).toBeGreaterThan(cadenceIdx);
    });


    it('caps the rewrite loop at 3 attempts when the pass-bar keeps failing on every try', async () => {
      // All 5 attempts fail (we only need 4: original + 3 rewrites).
      const alwaysFailing = Array.from({ length: 5 }, () => articleScoreWithPassBar(uniformParagraphsFailure()));
      const { useCase, llm } = buildUseCase({ scores: alwaysFailing });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(3);
      expect(job.rewriteCount).toBe(3);
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      // Even at the cap, the best-attempt return is the best of the 4 scores (all 0).
      // We can't really pick a "best" among all-zero scores, but it should still be a valid ArticleScore.
      expect(job.score).not.toBeNull();
      expect(job.score!.overallScore).toBe(0); // clamped by pass-bar
    });

    it('does not rewrite when the first draft clears the pass-bar', async () => {
      const { useCase, llm } = buildUseCase({
        threshold,
        // First (and only) score: pass-bar passes, all categories at 90.
        scores: [articleScore(90)],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
      expect(job.rewriteCount).toBe(0);
      expect(job.status).toBe(DraftJobStatus.COMPLETED);
    });

    it('pass-bar failure overrides category-floor passes (overallScore is clamped to 0)', async () => {
      // Even with all categories at 90 (passes threshold floors), the
      // pass-bar failure makes overallScore=0, which fails the overall
      // threshold (80) and triggers a rewrite.
      const scoreWithPassBarFailButCategoriesFine = articleScoreWithPassBar(uniformParagraphsFailure(), 90);
      const { useCase, llm } = buildUseCase({
        threshold,
        scores: [scoreWithPassBarFailButCategoriesFine, articleScore(90)],
      });
      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
      expect(job.scoreHistory[0].overallScore).toBe(0); // clamped
      expect(job.scoreHistory[1].overallScore).toBe(90);
    });
  });

  // ---- Never-fail pipeline (batches B2/B3, 2026-10) ----
  //
  // Retry delays collapse to ~1ms under jest (NODE_ENV=test; see
  // src/common/pipeline-retry-policy.ts), so these specs exercise the real
  // backoff loop without real timers.

  describe('step-level restart (batch B2)', () => {
    it('restarts the LLM draft step once after a transient failure, then completes', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftRejections: [new Error('Anthropic 529 overloaded')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.restartCount).toBe(1);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(2);
    });

    it('restarts the draft step twice (the 5s-then-20s backoff path) when the third try succeeds', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftRejections: [new Error('fail 1'), new Error('fail 2')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.restartCount).toBe(2);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(3);
    });

    it('restarts the eq-scoring step after a transient judge failure', async () => {
      const { useCase, scoring } = buildUseCase({
        scores: [articleScore(95)],
        scoreRejections: [new Error('judge 429 rate limited')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.restartCount).toBe(1);
      expect(jest.mocked(scoring.scoreArticle)).toHaveBeenCalledTimes(2);
    });

    it('restarts the revise step after a transient failure inside the rewrite loop', async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(50, ['EDITORIAL']), articleScore(90)],
        reviseRejections: [new Error('revise call socket reset')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(job.rewriteCount).toBe(1);
      expect(job.restartCount).toBe(1);
      expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(2);
    });
  });

  describe('job-level never-fail loop (batch B3)', () => {
    it('restarts the whole pipeline from RESEARCHING when step restarts are exhausted, and completes when the provider recovers', async () => {
      // Three draft failures: attempt 1 burns its 2 step restarts and the
      // third failure escapes to the job loop; attempt 2 starts fresh and
      // succeeds.
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftRejections: [new Error('fail a'), new Error('fail b'), new Error('fail c')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(4);
      // Only attempt 1 needed restarts; the job-level restart itself is not
      // a step restart and is not counted in restartCount.
      expect(job.restartCount).toBe(2);
    });

    it('config-class errors fail fast: no step restart, no job restart, immediate FAILED', async () => {
      const { LlmNotConfiguredError } = await import('../../domain/errors/llm.error');
      const { useCase, llm } = buildUseCase({
        draftRejections: [new LlmNotConfiguredError('ANTHROPIC_API_KEY')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.FAILED);
      expect(job.errorMessage).toContain('ANTHROPIC_API_KEY is not configured');
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(1);
      expect(job.restartCount).toBe(0);
    });

    it('an unresolvable writer persona (WriterNotFoundError) fails fast without burning LLM calls', async () => {
      const { WriterNotFoundError } = await import('../../../writer-directory/domain/errors/writer-directory.error');
      const { useCase, llm } = buildUseCase({ personaError: new WriterNotFoundError('ghost-writer') });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.FAILED);
      expect(job.errorMessage).toContain('ghost-writer');
      expect(jest.mocked(llm.draftArticle)).not.toHaveBeenCalled();
      expect(job.restartCount).toBe(0);
    });

    it('backstops at MAX_JOB_ATTEMPTS: persistent failure → FAILED with a clear message and full restart accounting', async () => {
      const { useCase, llm } = buildUseCase({
        // 3 draft calls per attempt (initial + 2 step restarts) x 10 attempts.
        draftRejections: Array.from({ length: 30 }, () => new Error('provider keeps failing')),
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.FAILED);
      expect(job.errorMessage).toContain('after 10 attempts');
      expect(job.errorMessage).toContain('provider keeps failing');
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(30);
      expect(job.restartCount).toBe(20);
    });

    it('whole-job spend cap: FAILED with "spend cap reached after N attempts" once cumulative spend meets maxBudgetUsd', async () => {
      // claude-sonnet-5 is $2/MTok input: 1M input tokens = $2, over the $1 cap.
      const { useCase } = buildUseCase({
        draftUsage: { inputTokens: 1_000_000, outputTokens: 0 },
        scores: [articleScore(95)],
        scoreError: new Error('judge down'),
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', 1);

      expect(job.status).toBe(DraftJobStatus.FAILED);
      expect(job.errorMessage).toMatch(/spend cap reached after 1 attempt/);
    });

    it('logs one pipeline-restart regression entry per failed attempt, plus the single terminal entry', async () => {
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        draftRejections: [new Error('fail a'), new Error('fail b'), new Error('fail c')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      const entries = jest.mocked(appendRegressionEntry).mock.calls.map((call) => call[0]);
      expect(entries).toHaveLength(2);
      expect(entries[0].warningClasses).toEqual(['pipeline-restart']);
      expect(entries[1].status).toBe(DraftJobStatus.COMPLETED);
    });
  });

  describe('research bundle resume (B2/B3 reuse)', () => {
    /** Bundle whose fingerprint matches the request the use case builds for a plain `topic` on `pilot.example`. */
    function bundleForTopic(topic: string, site = 'pilot.example', fingerprintOverride?: string): ResearchBundle {
      // Typed against ResearchFingerprintInput — the exact (narrow) parameter
      // fingerprintResearchRequest accepts — so the helper can't drift from
      // the fields the fingerprint actually hashes (sentinel NIT 2026-10-27).
      const request: ResearchFingerprintInput = { topic, site, verifiedFacts: [], requiredSources: [] };
      return {
        fingerprint: fingerprintOverride ?? fingerprintResearchRequest(request),
        model: 'claude-sonnet-5',
        provider: 'anthropic',
        messages: [],
        sources: ['https://example.com/research'],
        evidence: [{ url: 'https://example.com/research', content: 'evidence snippet' }],
        toolCalls: [],
        researchSummary: 'findings summary',
        usage: { inputTokens: 100, outputTokens: 50 },
        createdAt: new Date().toISOString(),
      };
    }

    it('restarts the draft step after a transient failure WITHOUT re-running research (B2, research called once)', async () => {
      const bundle = bundleForTopic('topic');
      const research = jest.fn().mockResolvedValue(bundle);
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        research,
        draftRejections: [new Error('transient write failure')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(research).toHaveBeenCalledTimes(1);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(2);
      // Both draft attempts resume from the same bundle — the second call is
      // the retry, and it must carry the completed research, not a bare request.
      expect(jest.mocked(llm.draftArticle).mock.calls[1][1]).toBe(bundle);
      expect(job.restartCount).toBe(1);
    });

    it('a pipeline attempt restart (B3) reuses the completed research instead of re-running the tool loop', async () => {
      const bundle = bundleForTopic('topic');
      const research = jest.fn().mockResolvedValue(bundle);
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        research,
        draftRejections: [new Error('fail a'), new Error('fail b'), new Error('fail c')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      // Headline behavior: two pipeline attempts, ONE research pass. The old
      // design re-ran the full tool loop on every attempt.
      expect(research).toHaveBeenCalledTimes(1);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(4);
      expect(jest.mocked(llm.draftArticle).mock.calls[3][1]).toBe(bundle);
    });

    it('backstop at MAX_JOB_ATTEMPTS still applies with research: 1 research pass, 30 draft attempts, all from the same bundle', async () => {
      const bundle = bundleForTopic('topic');
      const research = jest.fn().mockResolvedValue(bundle);
      const { useCase, llm } = buildUseCase({
        research,
        draftRejections: Array.from({ length: 30 }, () => new Error('provider keeps failing')),
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.FAILED);
      expect(job.errorMessage).toContain('after 10 attempts');
      expect(research).toHaveBeenCalledTimes(1);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(30);
      for (const call of jest.mocked(llm.draftArticle).mock.calls) {
        expect(call[1]).toBe(bundle);
      }
    });

    it('a bundle whose fingerprint does not match the request is not reused (stale research is re-run)', async () => {
      const research = jest.fn().mockResolvedValue(bundleForTopic('topic', 'pilot.example', 'stale-fingerprint'));
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        research,
        draftRejections: [new Error('fail a'), new Error('fail b'), new Error('fail c')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      // Attempt 1 cached a bundle whose fingerprint doesn't match the rebuilt
      // request, so attempt 2 re-researched instead of reusing it.
      expect(research).toHaveBeenCalledTimes(2);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(4);
    });

    it('accounts the research-half tokens once per job even when the bundle is reused across attempts', async () => {
      const research = jest.fn().mockResolvedValue(bundleForTopic('topic'));
      const { useCase } = buildUseCase({
        scores: [articleScore(95)],
        research,
        draftUsage: { inputTokens: 10, outputTokens: 5 },
        draftRejections: [new Error('fail a'), new Error('fail b'), new Error('fail c')],
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      // Research 100/50 once + the single successful draft attempt at 10/5
      // (the first three draft calls reject, so they add no usage).
      expect(job.usage.inputTokens).toBe(100 + 10);
      expect(job.usage.outputTokens).toBe(50 + 5);
    });

    it('warns loudly when the research bundle omits its optional usage field (cost gap is visible, not silent)', async () => {
      // Sentinel review WARN 2026-10-27: bundle.usage is optional; an adapter
      // that omits it would silently under-report job cost. The accounting
      // stays zero, but the warn must fire on the production path.
      const bundle: ResearchBundle = { ...bundleForTopic('topic'), usage: undefined };
      const research = jest.fn().mockResolvedValue(bundle);
      const { useCase, logger } = buildUseCase({
        scores: [articleScore(95)],
        research,
        draftUsage: { inputTokens: 10, outputTokens: 5 },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      const usageGapWarnings = jest
        .mocked(logger.warn)
        .mock.calls.filter((call) => typeof call[1] === 'string' && /no usage field/.test(call[1]));
      expect(usageGapWarnings).toHaveLength(1);
      expect(typeof (usageGapWarnings[0][0] as { jobId: unknown }).jobId).toBe('string');
      // Only the write-phase usage is accounted; the research half is the gap.
      expect(job.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    });

    it('no-research fallback: a port WITHOUT research() runs draftArticle(request) with no bundle and accounts usage from the draft result alone', async () => {
      // buildUseCase without a `research` override leaves the port's optional
      // research method unimplemented — the self-contained path every
      // deployment on a research-less adapter still runs (sentinel review
      // WARN 2026-10-27: this branch was untested).
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftUsage: { inputTokens: 42, outputTokens: 7 },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.draftArticle).mock.calls.every((call) => call[1] === undefined)).toBe(true);
      expect(job.usage).toEqual({ inputTokens: 42, outputTokens: 7 });
    });

    it("no-research fallback: the 'llm-drafting' step restart still works without a bundle", async () => {
      const { useCase, llm } = buildUseCase({
        scores: [articleScore(95)],
        draftRejections: [new Error('transient write failure')],
        draftUsage: { inputTokens: 10, outputTokens: 5 },
      });

      const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

      expect(job.status).toBe(DraftJobStatus.COMPLETED);
      expect(jest.mocked(llm.draftArticle)).toHaveBeenCalledTimes(2);
      // Both the failed first call and the restarted retry are bundle-less.
      expect(jest.mocked(llm.draftArticle).mock.calls.every((call) => call[1] === undefined)).toBe(true);
      expect(job.restartCount).toBe(1);
      // Usage from the single completed draft call only — a rejected call
      // throws before a usage-bearing result exists, so there is nothing
      // to account for it (same convention as the research-path tests).
      expect(job.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    });
  });
});

describe('DraftArticleUseCase per-client LLM resolution', () => {
  const registryFor = (clients: Array<{ clientKey: string; blogUuid?: string; domain?: string }>) =>
    ({
      findByBlogUuid: jest.fn((blogUuid: string) =>
        Promise.resolve(clients.find((c) => c.blogUuid === blogUuid) ?? null),
      ),
      findByDomain: jest.fn((domain: string) =>
        Promise.resolve(clients.find((c) => c.domain === domain.toLowerCase()) ?? null),
      ),
    }) as never;

  const moduleRefWith = (registry: unknown) =>
    ({ get: jest.fn((token: unknown) => (token as { name?: string }).name === 'ClientRegistry' ? registry : null) }) as never;

  it('passes the resolved clientKey to draftArticle when the site domain matches a client', async () => {
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWith(registryFor([{ clientKey: 'initech', domain: 'pilot.example' }])),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].clientKey).toBe('initech');
  });

  it('prefers the job blogUuid match over the site domain match', async () => {
    const { useCase, llm, jobs } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWith(registryFor([{ clientKey: 'globex', blogUuid: 'blog-1' }])),
    });

    const jobId = useCase.start('alex-rivera', 'anything.example', 'topic', undefined, undefined, 'blog-1');
    // start() is fire-and-forget; poll the in-memory store until the run lands.
    for (let i = 0; i < 100 && jobs.get(jobId)?.status !== DraftJobStatus.COMPLETED; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(jobs.get(jobId)?.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].clientKey).toBe('globex');
  });

  it('leaves clientKey undefined when no client matches and when no registry is present', async () => {
    const { useCase, llm } = buildUseCase({ scores: [articleScore(95)] });

    await useCase.runAndWait('alex-rivera', 'unknown.example', 'topic');

    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].clientKey).toBeUndefined();
  });
});
describe('DraftArticleUseCase Mechanism A (target query + SERP landscape)', () => {
  const fakeLandscape: SerpLandscape = {
    query: 'windows 10 esu signup',
    fetchedAt: '2026-10-09T00:00:00.000Z',
    results: [
      {
        url: 'https://example.com/esu-guide',
        title: 'Windows 10 ESU Signup Guide',
        headings: ['how to enroll', 'eligibility requirements'],
        wordCount: 1200,
        snippet: 's',
        fetched: true,
      },
    ],
    subtopics: ['how to enroll', 'eligibility requirements'],
    entities: ['Windows 10'],
  };

  /** ModuleRef stub that answers SERP_LANDSCAPE_BUILDER with the given builder (or null). */
  const moduleRefWithSerpBuilder = (builder: unknown) =>
    ({
      get: jest.fn((token: unknown) => (token === SERP_LANDSCAPE_BUILDER ? builder : null)),
    }) as never;

  it('targetQuery: measures the landscape pre-draft and passes query + landscape to the draft request and the SEO scoring context', async () => {
    const builder = { buildForQuery: jest.fn().mockResolvedValue(fakeLandscape) };
    const { useCase, llm, scoring } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, undefined, 'windows 10 esu signup');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(builder.buildForQuery).toHaveBeenCalledWith('windows 10 esu signup');
    const request = jest.mocked(llm.draftArticle).mock.calls[0][0];
    expect(request.targetQuery).toBe('windows 10 esu signup');
    expect(request.serpLandscape).toEqual(fakeLandscape);
    // Every scoreArticle call carries the seo context so coverage metrics compute.
    for (const call of jest.mocked(scoring.scoreArticle).mock.calls) {
      expect(call[2]?.seo).toEqual({ targetQuery: 'windows 10 esu signup', serpLandscape: fakeLandscape });
    }
  });

  it('targetQuery: a failed landscape measurement degrades to query-only metrics (serpLandscape null) — the job still completes', async () => {
    const builder = { buildForQuery: jest.fn().mockResolvedValue(null) };
    const { useCase, llm, scoring } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, undefined, 'windows 10 esu signup');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].serpLandscape).toBeNull();
    for (const call of jest.mocked(scoring.scoreArticle).mock.calls) {
      expect(call[2]?.seo).toEqual({ targetQuery: 'windows 10 esu signup', serpLandscape: null });
    }
  });

  it('targetQuery: the B3 pipeline-restart loop reuses the stamped landscape across attempts (measured once)', async () => {
    // Attempt 1 measures + caches the landscape, then the draft step throws
    // and the never-fail loop restarts the pipeline. Attempt 2 must validate
    // the stamp (jobId + blogUuid + targetQuery) and hit the cache — a
    // second buildForQuery call would mean the stamp regressed.
    const builder = { buildForQuery: jest.fn().mockResolvedValue(fakeLandscape) };
    const { useCase } = buildUseCase({
      scores: [articleScore(95)],
      draftRejections: [new Error('transient provider overload')],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, undefined, 'windows 10 esu signup');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(builder.buildForQuery).toHaveBeenCalledTimes(1);
  });

  describe('serpLandscape cache stamp validation (sentinel WARN 2026-10-30)', () => {
    // The cache artifact must carry { jobId, blogUuid, targetQuery } and
    // every field must match the current request context on read — a stamp
    // mismatch (or a legacy unstamped artifact) re-measures instead of
    // serving a landscape that belongs to another query/blog/request.
    const directResolve = (
      useCase: unknown,
      jobId: string,
      targetQuery: string,
    ): Promise<SerpLandscape | null> => {
      const resolver = useCase as {
        resolveSerpLandscapeBestEffort(jobId: string, targetQuery: string): Promise<SerpLandscape | null>;
      };
      return resolver.resolveSerpLandscapeBestEffort(jobId, targetQuery);
    };

    async function seededUseCase(blogUuid: string | null = null) {
      const builder = { buildForQuery: jest.fn().mockResolvedValue(fakeLandscape) };
      const { useCase, jobs } = buildUseCase({ moduleRef: moduleRefWithSerpBuilder(builder) });
      const jobId = randomUUID();
      jobs.create(jobId);
      if (blogUuid) jobs.update(jobId, { blogUuid });
      // First resolve: nothing cached — measures, then saves a VALID stamp.
      // Awaiting matters: the test then overwrites the artifact with a
      // tampered stamp, which the un-awaited save would clobber.
      await directResolve(useCase, jobId, 'windows 10 esu signup');
      return { builder, useCase, jobs, jobId };
    }

    it('a fully matching stamp is a cache hit (builder not called again)', async () => {
      const builder = { buildForQuery: jest.fn().mockResolvedValue(fakeLandscape) };
      const { useCase, jobs } = buildUseCase({ moduleRef: moduleRefWithSerpBuilder(builder) });
      const jobId = randomUUID();
      jobs.create(jobId);
      await jobs.saveArtifact(jobId, 'serpLandscape', {
        jobId,
        blogUuid: null,
        targetQuery: 'windows 10 esu signup',
        createdAt: new Date().toISOString(),
        landscape: fakeLandscape,
      });

      expect(await directResolve(useCase, jobId, 'windows 10 esu signup')).toEqual(fakeLandscape);
      expect(builder.buildForQuery).not.toHaveBeenCalled();
    });

    it.each([
      ['blogUuid', { blogUuid: 'other-blog' }],
      ['jobId', { jobId: 'somebody-elses-job' }],
      ['targetQuery', { targetQuery: 'iphone duo price' }],
    ])('a mismatched %s stamp re-measures instead of serving the cached landscape', async (_field, patch) => {
      const { builder, useCase, jobs, jobId } = await seededUseCase();
      await jobs.saveArtifact(jobId, 'serpLandscape', {
        jobId,
        blogUuid: null,
        targetQuery: 'windows 10 esu signup',
        createdAt: new Date().toISOString(),
        landscape: fakeLandscape,
        ...patch,
      });

      expect(await directResolve(useCase, jobId, 'windows 10 esu signup')).toEqual(fakeLandscape);
      // 2 = the seed resolve + the re-measurement. A cache HIT would leave
      // it at 1 — the count IS the discriminator, both return fakeLandscape.
      expect(builder.buildForQuery).toHaveBeenCalledTimes(2);
    });

    it('a legacy unstamped artifact (createdAt + landscape only) is re-measured, not trusted', async () => {
      const { builder, useCase, jobs, jobId } = await seededUseCase();
      await jobs.saveArtifact(jobId, 'serpLandscape', {
        createdAt: new Date().toISOString(),
        landscape: fakeLandscape,
      });

      expect(await directResolve(useCase, jobId, 'windows 10 esu signup')).toEqual(fakeLandscape);
      // 2 = the seed resolve + the re-measurement. A cache HIT would leave
      // it at 1 — the count IS the discriminator, both return fakeLandscape.
      expect(builder.buildForQuery).toHaveBeenCalledTimes(2);
    });
  });

  it('no targetQuery: no builder call, request carries no query, and scoring gets a null seo context (pre-Mechanism-A behavior)', async () => {
    const builder = { buildForQuery: jest.fn().mockResolvedValue(fakeLandscape) };
    const { useCase, llm, scoring } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(builder.buildForQuery).not.toHaveBeenCalled();
    const request = jest.mocked(llm.draftArticle).mock.calls[0][0];
    expect(request.targetQuery).toBeUndefined();
    for (const call of jest.mocked(scoring.scoreArticle).mock.calls) {
      expect(call[2]?.seo ?? null).toBeNull();
    }
  });
});

describe('DraftArticleUseCase Mechanism A revise loop (seoShort)', () => {
  const landscapeForLoop: SerpLandscape = {
    query: 'windows 10 esu signup',
    fetchedAt: '2026-10-09T00:00:00.000Z',
    results: [],
    subtopics: ['how to enroll', 'eligibility requirements'],
    entities: [],
  };

  const coverageMetric = (normalizedScore: number): MetricResult => ({
    name: 'serp_subtopic_coverage',
    category: 'SEO',
    rawValue: normalizedScore / 100,
    normalizedScore,
  });

  it('rewrites once when serp_subtopic_coverage is below the floor, with the named missing subtopics in the feedback', async () => {
    const builder = { buildForQuery: jest.fn().mockResolvedValue(landscapeForLoop) };
    const { useCase, llm } = buildUseCase({
      threshold,
      scores: [articleScore(95, [], [coverageMetric(50)]), articleScore(95, [], [coverageMetric(100)])],
      moduleRef: ({
        get: jest.fn((token: unknown) => (token === SERP_LANDSCAPE_BUILDER ? builder : null)),
      }) as never,
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic', undefined, undefined, 'windows 10 esu signup');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).toHaveBeenCalledTimes(1);
    const feedback = jest.mocked(llm.reviseArticle).mock.calls[0][2];
    expect(feedback).toContain('SEO COVERAGE');
    expect(feedback).toContain('windows 10 esu signup');
    expect(feedback).toContain('how to enroll');
    expect(feedback).toContain('eligibility requirements');
  });

  it('does NOT rewrite for SEO alone when the job has no target query (metrics absent → condition inert)', async () => {
    const { useCase, llm } = buildUseCase({
      threshold,
      scores: [articleScore(95)],
    });

    const job = await useCase.runAndWait('alex-rivera', 'pilot.example', 'topic');

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.reviseArticle)).not.toHaveBeenCalled();
    expect(job.rewriteCount).toBe(0);
  });
});

describe('DraftArticleUseCase Mechanism A2 (secondary keywords)', () => {
  const landscapeFor = (query: string, subtopics: string[]): SerpLandscape => ({
    query,
    fetchedAt: '2026-10-09T00:00:00.000Z',
    results: [],
    subtopics,
    entities: [],
  });

  const primaryLandscape = landscapeFor('windows 10 esu signup', ['how to enroll', 'eligibility requirements']);
  const secondaryLandscape = landscapeFor('windows 10 end of life', ['upgrade to windows 11', 'october 2026 deadline']);

  const moduleRefWithSerpBuilder = (builder: unknown) =>
    ({
      get: jest.fn((token: unknown) => (token === SERP_LANDSCAPE_BUILDER ? builder : null)),
    }) as never;

  it('normalizes secondaries (dedupe + primary-drop + trim) and threads them to the job, the builder, the request, and the seo context', async () => {
    const builder = {
      buildForQuery: jest.fn((q: string) => Promise.resolve(q === 'windows 10 esu signup' ? primaryLandscape : secondaryLandscape)),
    };
    const { useCase, llm, scoring } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait(
      'alex-rivera', 'pilot.example', 'topic', undefined, undefined,
      'windows 10 esu signup',
      [' windows 10 end of life ', 'WINDOWS 10 ESU SIGNUP', 'windows 10 end of life'],
    );

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    // Normalized once: trimmed, deduped case-insensitively, primary dropped.
    expect(job.secondaryQueries).toEqual(['windows 10 end of life']);
    // One measurement per query that survived normalization.
    expect(builder.buildForQuery).toHaveBeenCalledTimes(2);
    expect(builder.buildForQuery).toHaveBeenCalledWith('windows 10 esu signup');
    expect(builder.buildForQuery).toHaveBeenCalledWith('windows 10 end of life');
    const request = jest.mocked(llm.draftArticle).mock.calls[0][0];
    expect(request.secondaryQueries).toEqual(['windows 10 end of life']);
    // Rank-preserving union: primary subtopics first, then secondary-only ones.
    expect(request.serpLandscape?.query).toBe('windows 10 esu signup');
    expect(request.serpLandscape?.subtopics).toEqual([
      'how to enroll',
      'eligibility requirements',
      'upgrade to windows 11',
      'october 2026 deadline',
    ]);
    for (const call of jest.mocked(scoring.scoreArticle).mock.calls) {
      expect(call[2]?.seo).toEqual({
        targetQuery: 'windows 10 esu signup',
        secondaryQueries: ['windows 10 end of life'],
        serpLandscape: request.serpLandscape,
      });
    }
  });

  it('a failed secondary measurement drops only that secondary — the draft still completes on the primary landscape', async () => {
    const builder = {
      buildForQuery: jest.fn((q: string) =>
        q === 'windows 10 esu signup' ? Promise.resolve(primaryLandscape) : Promise.reject(new Error('SearXNG timeout')),
      ),
    };
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait(
      'alex-rivera', 'pilot.example', 'topic', undefined, undefined,
      'windows 10 esu signup',
      ['windows 10 end of life'],
    );

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].serpLandscape?.subtopics).toEqual([
      'how to enroll',
      'eligibility requirements',
    ]);
  });

  it('without a targetQuery, secondaries are ignored entirely — job stores [], builder never called', async () => {
    const builder = { buildForQuery: jest.fn().mockResolvedValue(primaryLandscape) };
    const { useCase, llm } = buildUseCase({
      scores: [articleScore(95)],
      moduleRef: moduleRefWithSerpBuilder(builder),
    });

    const job = await useCase.runAndWait(
      'alex-rivera', 'pilot.example', 'topic', undefined, undefined,
      undefined,
      ['windows 10 end of life'],
    );

    expect(job.status).toBe(DraftJobStatus.COMPLETED);
    expect(job.secondaryQueries).toEqual([]);
    expect(builder.buildForQuery).not.toHaveBeenCalled();
    expect(jest.mocked(llm.draftArticle).mock.calls[0][0].secondaryQueries).toEqual([]);
  });
});
