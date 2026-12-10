import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';
import { ClientRegistry } from '../../../client-configs/application/client-registry.service';
import { ClientSettings } from '../../../client-configs/application/client-settings.service';
import { runAsClient } from '../../../client-configs/application/run-as-client';
import { GetWriterPersonaUseCase } from '../../../persona/application/use-cases/get-writer-persona.use-case';
import { scoreVoiceMatch, type VoiceMatchResult } from '../../../persona/domain/voice-match';
import {
  LLM_PORT,
  type DraftArticleRequest,
  type DraftArticleResult,
  type LlmPort,
  type TokenUsage,
} from '../../domain/ports/llm.port';
import {
  SCORING_PORT,
  type ArticleScore,
  type ScoringPort,
  type SeoScoringContext,
} from '../../../scoring/domain/ports/scoring.port';
import { SERP_LANDSCAPE_BUILDER, type SerpLandscapeBuilderPort } from '../../../seo/domain/ports/serp-landscape.port';
import { mergeSerpLandscapes, normalizeSecondaryQueries, type SerpLandscape } from '../../../seo/domain/serp-landscape';
import { GetSiteThresholdUseCase } from '../../../scoring/application/use-cases/get-site-threshold.use-case';
import { DraftGateSiteThresholdUseCase } from '../../../scoring/application/use-cases/draft-gate-site-threshold.use-case';
import { DraftGatePersonaCollapseUseCase } from '../../../scoring/application/use-cases/draft-gate-persona-collapse.use-case';
import { evaluateThreshold, type ThresholdVerdict } from '../../../scoring/domain/threshold';
import {
  buildRewriteFeedback,
  buildEmDashFeedback,
  buildExternalLinksFeedback,
  buildEvidenceConsistencyFeedback,
  buildSeoCoverageFeedback,
  type EditorGuidance,
} from '../../../scoring/domain/rewrite-feedback';
import { SEO_COVERAGE_FLOOR, findMissingSubtopics, partitionSecondaryKeywords } from '../../../scoring/domain/seo-metrics';
import { pickBestAttemptIndex, type DraftAttempt } from '../../../scoring/domain/pick-best-attempt';
import {
  findAiHallmarkHits,
  buildAiHallmarkFeedback,
  findSoftMirrorHits,
  buildSoftMirrorWarning,
} from '../../../scoring/domain/ai-hallmarks';
import {
  MIN_EXTERNAL_LINKS,
  findEmDashOffenderSentences,
} from '../../../scoring/domain/mechanical-metrics';
import { CADENCE_EM_DASH_CEILING } from '../../domain/drafting-prompts';
import { DraftJobStore, type DraftJob } from '../../infrastructure/draft-job.store';
import { fingerprintResearchRequest, type ResearchBundle } from '../../domain/research-bundle';
import { DraftJobStatus } from '../../presentation/graphql/draft-job.type';
import { AppConfigService } from '../../../config/app-config.service';
import { calculateCost, getAnthropicPricing, type ModelPricing } from '../../domain/pricing';
import { buildPlagiarismFeedback, checkPlagiarism } from '../../domain/plagiarism-check';
import { buildGroundingWarning, checkEvidenceGrounding } from '../../domain/evidence-grounding';
import { buildRepetitionWarning, checkRepetition } from '../../domain/repetition-check';
import { buildStructuralTellsWarning, checkStructuralTells } from '../../domain/structural-tells';
import { buildFactCheckWarning, buildClaimRevisionFeedback } from '../../domain/claim-verification';
import { buildConsistencyWarning, checkConsistency } from '../../domain/consistency-check';
import { collectSpanRepairUnits, spliceRepairs } from '../../domain/span-repair';
import { buildBriefComplianceWarning, checkBriefCompliance, extractBriefUrls, extractVerifiedFactLines, parseBriefRules } from '../../domain/brief-compliance';
import {
  buildTechnicalAccuracyFeedback,
  buildTechnicalAccuracyWarning,
  checkTechnicalAccuracy,
} from '../../domain/technical-accuracy';
import {
  buildDerivedLedgerEntries,
  validateClaimLedger,
} from '../../domain/claim-ledger-validation';
import {
  buildAbsenceClaimFeedback,
  buildAbsenceContradictionPrompt,
  findAbsenceClaims,
  parseAbsenceContradictions,
  type AbsenceContradiction,
} from '../../domain/absence-claims';
import { writeShipManifest } from '../../domain/ship-manifest';
import { appendRegressionEntry, buildRegressionEntry } from '../../domain/regression-log';
import { isFailFastPipelineError } from '../../domain/errors/fail-fast-pipeline.error';
import { LlmError } from '../../domain/errors/llm.error';
import {
  JOB_RETRY_MAX_BACKOFF_MS,
  jobRetryBaseDelayMs,
  sleep,
  stepRestartBaseDelayMs,
} from '../../../common/pipeline-retry-policy';

/** Ticket-specified cap on the rewrite loop (P3). */
const MAX_REWRITES = 3;

/**
 * Hard cap on the TOTAL revision iterations in one pipeline attempt, across
 * every defect budget below. Without it the per-class budgets sum to 3 quality
 * + 5 plagiarism + 3 hallmark + 3 tech-accuracy = up to 14 revisions per
 * attempt (each a full LLM revise + rescore), which in practice reads as the
 * rewrite loop running without stop. Once the cap is hit the loop ends and the
 * job completes with the best attempt (or throws the retryable plagiarism
 * error, whose never-complete-with-copied-text invariant is unaffected).
 */
const MAX_TOTAL_REVISIONS = 4;
/**
 * Batch B4 plagiarism MUST-fix budget: MAX_PLAGIARISM_REPAIRS dedicated
 * revisions against the buildPlagiarismFeedback spans, on top of (not
 * double-counted with) the MAX_REWRITES quality revisions — one revision
 * that addresses both a quality failure and plagiarism consumes exactly one
 * slot from EACH budget. If verbatim overlap is STILL unresolved after this
 * many repairs, the pipeline throws a retryable-classified LlmError so the
 * B3 job-level never-fail loop restarts the job fresh; the job must never
 * reach COMPLETED while plagiarism is unresolved.
 */
const MAX_PLAGIARISM_REPAIRS = 5;
/**
 * Batch B4 AI-hallmark repair budget, independent of the 3 quality rewrites:
 * while hard hallmark hits (banned phrases / hard mirror constructions)
 * remain, the loop keeps revising, up to this many hallmark-driven
 * revisions. Deliberately smaller than the plagiarism budget and SOFT on
 * exhaustion (a warning, not a failure): unlike copied text, a leftover
 * stock phrase does not make the article unshippable.
 */
const MAX_HALLMARK_REPAIRS = 3;
/**
 * Technical-accuracy repair budget (same class as the AI-hallmark budget):
 * while the deterministic gate flags absolute language in procedure
 * sentences or how-to sections missing a confirm/fallback step, the loop
 * keeps revising, up to this many gate-driven revisions, independent of
 * the 3 quality rewrites. On exhaustion the job still completes (a
 * settings-path wording is salvageable by a human), but it carries a
 * 'technical-accuracy-fail' hold below and cannot ship until cleared.
 */
const MAX_TECH_ACCURACY_REPAIRS = 3;
/**
 * Job-level attempt backstop (batch B3): the never-fail loop restarts the
 * whole pipeline from RESEARCHING on any error that escapes the B2 step
 * restarts, but only up to this many TOTAL pipeline attempts per job —
 * after that the job is FAILED with a clear message. Config-class errors
 * (isFailFastPipelineError) bypass the loop entirely and fail on attempt 1.
 */
const MAX_JOB_ATTEMPTS = 10;

function addUsage(
  total: { inputTokens: number; outputTokens: number },
  usage: TokenUsage | undefined,
): void {
  if (!usage) return;
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
}

/**
 * Orchestrates a draft: persona (voice) + topic -> Claude (which does
 * its own web research via the native web_search tool) -> job store. Returns a jobId
 * immediately — drafting involves a real LLM call plus web search,
 * both too slow for a synchronous request (see the async-vs-polling
 * design decision made when the schema was first built).
 *
 * Two pre-flight gates fire BEFORE the LLM draft call, both immediately
 * after persona resolution. (1) site-threshold gate (HARD BLOCK via
 * WriterNoSiteThresholdError — drafting is refused until the operator
 * runs `eq-ce calibrate-threshold --site <site>` so the rewrite loop
 * has a real, sample-derived bar to anchor against). (2) persona-collapse
 * gate (INFORMATIONAL ONLY — verdict may set DraftJob.warning when the
 * requested writer is statistically paired with another, but the draft
 * proceeds; downstream editorial review is where the cost of twins is
 * paid, not on the pipeline). Hard-block rationale for (1): the prior
 * soft-warning fallback silently degraded the EQ-score half of the
 * rewrite loop — drafts looked like they cleared the bar when no bar
 * existed. Hard block makes the prereq visible.
 */
@Injectable()
export class DraftArticleUseCase {
  constructor(
    private readonly getPersona: GetWriterPersonaUseCase,
    @Inject(LLM_PORT) private readonly llm: LlmPort,
    @Inject(SCORING_PORT) private readonly scoring: ScoringPort,
    private readonly getThreshold: GetSiteThresholdUseCase,
    private readonly gateSiteThreshold: DraftGateSiteThresholdUseCase,
    private readonly gatePersonaCollapse: DraftGatePersonaCollapseUseCase,
    private readonly jobs: DraftJobStore,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
    /** Optional: present in the Nest app (lazy lookup), absent in unit tests → env defaults only. */
    private readonly moduleRef?: ModuleRef,
  ) {
    this.logger.setContext(DraftArticleUseCase.name);
  }

  /**
   * The clientKey (blog/site) for this job, resolved from the per-draft
   * blogUuid (dashboard "Start Draft" form) or the job's site domain via the
   * client registry. null when no client matches — the LLM adapter then uses
   * the ANTHROPIC_* env defaults. Lazy lookup avoids a static
   * DraftingModule → ClientConfigsModule → ClustersModule → PublishingModule →
   * DraftingModule import cycle.
   */
  private registryProvider: ClientRegistry | null | undefined;

  private clientRegistry(): ClientRegistry | null {
    if (this.registryProvider === undefined) {
      try {
        this.registryProvider = this.moduleRef?.get(ClientRegistry, { strict: false }) ?? null;
      } catch (e) {
        // Sentinel review: a lookup failure used to cache null SILENTLY,
        // permanently downgrading every blog to the deployment key. The null
        // cache means this warning fires once per process — enough to catch a
        // dropped module export without spamming per draft.
        this.logger.warn(
          { err: (e as Error).message },
          'ClientRegistry lookup failed; per-blog resolution disabled for this process (all blogs fall back to env defaults)',
        );
        this.registryProvider = null;
      }
    }
    return this.registryProvider;
  }

  private settingsProvider: ClientSettings | null | undefined;

  private clientSettings(): ClientSettings | null {
    if (this.settingsProvider === undefined) {
      try {
        this.settingsProvider = this.moduleRef?.get(ClientSettings, { strict: false }) ?? null;
      } catch (e) {
        // Same warn-once rationale as clientRegistry() above.
        this.logger.warn(
          { err: (e as Error).message },
          'ClientSettings lookup failed; per-blog LLM config disabled for this process (all blogs use env defaults)',
        );
        this.settingsProvider = null;
      }
    }
    return this.settingsProvider;
  }

  private serpBuilderProvider: SerpLandscapeBuilderPort | null | undefined;

  /**
   * Lazy lookup of the Mechanism A SERP-landscape builder (optional
   * dependency): present in the Nest app (SeoModule is registered on
   * DraftingModule), absent in unit tests that construct this use case
   * without a moduleRef. Lookup rather than constructor injection so
   * existing manual constructions in specs stay untouched — same pattern
   * as clientRegistry()/clientSettings() above.
   */
  private serpLandscapeBuilder(): SerpLandscapeBuilderPort | null {
    if (this.serpBuilderProvider === undefined) {
      try {
        this.serpBuilderProvider = this.moduleRef?.get(SERP_LANDSCAPE_BUILDER, { strict: false }) ?? null;
      } catch (e) {
        this.logger.warn(
          { err: (e as Error).message },
          'SERP landscape builder lookup failed; target-query drafts will proceed without a measured landscape',
        );
        this.serpBuilderProvider = null;
      }
    }
    return this.serpBuilderProvider;
  }

  /**
   * Measures (or reuses) the SERP landscape for a target query, pre-draft.
   * Best-effort by contract: any failure logs and returns null, which
   * downgrades the job to query-only SEO metrics — never to a failed
   * draft. The measured landscape is cached as a per-job artifact (key
   * `serpLandscape`) so a pipeline restart reuses it instead of re-hitting
   * SearXNG and the ranking pages.
   *
   * The artifact is stamped with { jobId, blogUuid, targetQuery, createdAt,
   * landscape } and every field is re-validated on read (sentinel review WARN
   * 2026-10-30): jobIds are randomUUID-per-create so cross-job collision is
   * not realistic today, but the stamp means a future store that reuses ids
   * can never serve a landscape measured for a different query, blog, or
   * tenant's request context. Legacy unstamped artifacts fail validation and
   * are simply re-measured.
   */
  private async resolveSerpLandscapeBestEffort(
    jobId: string,
    targetQuery: string,
    secondaryQueries: readonly string[] = [],
  ): Promise<SerpLandscape | null> {
    // getArtifact is async since the multi-tenancy merge (its disk
    // fallback read became async) — the landscape cache read must await.
    const blogUuid = this.jobs.get(jobId)?.blogUuid ?? null;
    const cached = (await this.jobs.getArtifact(jobId, 'serpLandscape')) as
      | { jobId?: unknown; blogUuid?: unknown; targetQuery?: unknown; createdAt: string; landscape: SerpLandscape }
      | undefined;
    if (
      cached &&
      cached.jobId === jobId &&
      cached.targetQuery === targetQuery &&
      (cached.blogUuid ?? null) === blogUuid &&
      cached.landscape?.query === targetQuery
    ) {
      this.logger.debug({ jobId, targetQuery }, 'SERP landscape cache hit; skipping re-measurement');
      return cached.landscape;
    }
    const builder = this.serpLandscapeBuilder();
    if (!builder) {
      this.logger.warn({ jobId, targetQuery }, 'No SERP landscape builder available; proceeding without a measured landscape');
      return null;
    }
    const landscape = await builder.buildForQuery(targetQuery);
    // Mechanism A2: each secondary keyword gets its own best-effort SERP
    // measurement; failures drop that secondary (its subtopics contribute
    // nothing) but never fail the draft — same best-effort contract as the
    // primary measurement. The draft's single landscape carries the
    // rank-preserving union.
    const secondaryLandscapes: SerpLandscape[] = [];
    for (const q of secondaryQueries) {
      try {
        const secondary = await builder.buildForQuery(q);
        if (secondary) secondaryLandscapes.push(secondary);
      } catch (e) {
        this.logger.warn({ jobId, secondaryQuery: q, err: (e as Error).message }, 'Secondary SERP measurement failed; continuing without it');
      }
    }
    const merged = landscape ? mergeSerpLandscapes(landscape, secondaryLandscapes) : null;
    if (merged) {
      // Best-effort persistence with the full re-validation stamp (see the
      // method doc): a failed write must not fail the measurement the
      // caller already has, and the stamp lets the cache read reject a
      // landscape measured for a different job, blog, or query.
      void this.jobs.saveArtifact(jobId, 'serpLandscape', {
        jobId,
        blogUuid,
        targetQuery,
        createdAt: new Date().toISOString(),
        landscape: merged,
      });
    }
    return merged;
  }

  private async resolveClientKey(jobId: string, site: string): Promise<string | undefined> {
    const registry = this.clientRegistry();
    if (!registry) return undefined;
    const blogUuid = this.jobs.get(jobId)?.blogUuid;
    const byBlog = blogUuid ? await registry.findByBlogUuid(blogUuid) : null;
    const client = byBlog ?? (await registry.findByDomain(site));
    return client?.clientKey;
  }

  /** The model this client's LLM calls will use — its own config over the env default. */
  private async resolveEffectiveModel(clientKey: string | undefined): Promise<string> {
    if (clientKey) {
      const perClient = await this.clientSettings()?.resolveLlm(clientKey);
      if (perClient?.model) return perClient.model;
    }
    return this.config.anthropic.model;
  }

  /**
   * @param maxBudgetUsd Whole-job cost cap for this run's LLM calls, matching
   * the CLI's `--max-budget`. Gates further REWRITES inside a pipeline
   * attempt (the first draft always happens) AND, across the never-fail
   * loop, bounds total spend: once cumulative usage exceeds the cap the job
   * is FAILED with "spend cap reached after N attempts" instead of
   * restarting. Unset (or 0) means uncapped — the MAX_JOB_ATTEMPTS
   * backstop is then the only bound. See the design note in `run`.
   */
  start(
    writerSlug: string,
    site: string,
    topic: string,
    maxBudgetUsd?: number,
    editorGuidance?: EditorGuidance,
    blogUuid?: string,
    targetQuery?: string,
    secondaryQueries?: string[],
  ): string {
    const jobId = randomUUID();
    this.jobs.create(jobId);
    // Per-draft blogUuid is the dashboard's "Start Draft" form
    // override; empty / absent falls back to CALLIOPE_BLOG_ID at the
    // publish step. Persist on the job so the ship path can read it
    // without re-plumbing. A null/empty value here means "use the
    // env-var default"; the publish step will fill in at mint time.
    if (blogUuid) this.jobs.update(jobId, { blogUuid });
    const secondaries = targetQuery ? normalizeSecondaryQueries(targetQuery, secondaryQueries) : [];
    void this.run(jobId, writerSlug, site, topic, maxBudgetUsd, editorGuidance, targetQuery, secondaries);
    return jobId;
  }

  status(jobId: string): DraftJob | null {
    return this.jobs.get(jobId);
  }

  /**
   * Listing for the draftJobs query — straight passthrough to the job
   * store. See DraftJobStore.list for the filter semantics and the
   * in-memory lifetime caveat.
   */
  listJobs(filter: { blogUuid?: string | null; status?: DraftJobStatus | null; limit?: number | null } = {}): DraftJob[] {
    return this.jobs.list(filter);
  }

  /**
   * Same pipeline as start(), but awaits completion and returns the
   * final job directly instead of a jobId to poll — for a caller
   * that's already synchronous/single-process (the eq-ce CLI's `draft`
   * command), where there's no separate client polling a shared job
   * store, just one process waiting for one result. `run` never
   * throws (it catches internally and sets FAILED+errorMessage), so
   * the returned job is always either COMPLETED or FAILED, never left PENDING.
   */
  async runAndWait(
    writerSlug: string,
    site: string,
    topic: string,
    maxBudgetUsd?: number,
    editorGuidance?: EditorGuidance,
    targetQuery?: string,
    secondaryQueries?: string[],
  ): Promise<DraftJob> {
    const jobId = randomUUID();
    this.jobs.create(jobId);
    const secondaries = targetQuery ? normalizeSecondaryQueries(targetQuery, secondaryQueries) : [];
    await this.run(jobId, writerSlug, site, topic, maxBudgetUsd, editorGuidance, targetQuery, secondaries);
    return this.jobs.get(jobId)!;
  }

  /**
   * Resolves real per-token pricing for the model the job will actually call
   * (the client's own configured model over the env default) from the static
   * verified table. Returns null (never a guessed number) when pricing is not
   * known, e.g. an unlisted model such as MiniMax or Kimi: callers must treat
   * null as "budget enforcement unavailable", not "free".
   */
  private async resolvePricing(clientKey: string | undefined): Promise<ModelPricing | null> {
    return getAnthropicPricing(await this.resolveEffectiveModel(clientKey));
  }

  /**
   * Never-fail job runner (batch B3). The pipeline body runs inside a
   * job-level retry loop: any error escaping the B2 step restarts (other
   * than a fail-fast config error) logs a regression entry, backs off
   * exponentially (base EQ_JOB_RETRY_BASE_DELAY_MS, doubling, capped at
   * 60s), and restarts the whole pipeline from RESEARCHING — transient
   * provider failures, parse-reprompt dead ends, and unexpected bugs all
   * get a fresh pipeline attempt. Three terminal paths, all bounded:
   *   - COMPLETED: a pipeline attempt finished (existing behavior).
   *   - FAILED immediately: fail-fast config error (missing API key,
   *     unresolvable persona, no calibrated site threshold) — retrying
   *     cannot help, so the job fails fast with the original message.
   *   - FAILED after MAX_JOB_ATTEMPTS attempts: the backstop. With
   *     maxBudgetUsd set, the whole-job spend cap can also end the loop
   *     earlier ("spend cap reached after N attempts"); when maxBudgetUsd
   *     is unset the attempt backstop is the only bound.
   * totalUsage is shared across ALL attempts — usage accumulates on the
   * job even when the pipeline keeps restarting, so a failed job reports
   * what it actually spent. Terminal transitions stay COMPLETED/FAILED
   * only; the manifest/regression writes still run on every terminal state.
   */
  private async run(
    jobId: string,
    writerSlug: string,
    site: string,
    topic: string,
    maxBudgetUsd?: number,
    editorGuidance?: EditorGuidance,
    targetQuery?: string,
    secondaryQueries?: string[],
  ): Promise<void> {
    // Declared outside the try block (not alongside its first addUsage call) so the
    // catch block below can still persist whatever was genuinely spent before a
    // mid-pipeline failure — a job that fails after real LLM calls must not silently
    // report $0 in usage just because it never reached the COMPLETED path.
    // totalUsage also accumulates across job-level attempts: every restart re-runs
    // the pipeline, and each re-run's real spend must land on the job.
    const totalUsage = { inputTokens: 0, outputTokens: 0 };
    // Resolved once per job (not per attempt): the blog a job writes for does
    // not change across restarts, and every attempt + both pricing calls must
    // agree on which client's LLM config applies.
    const clientKey = await this.resolveClientKey(jobId, site);
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          // The client's own Cerberus app + blog apply to the persona lookup inside the attempt.
          await runAsClient(this.moduleRef, clientKey, () =>
            this.runPipelineAttempt(jobId, writerSlug, site, topic, maxBudgetUsd, editorGuidance, totalUsage, clientKey, targetQuery, secondaryQueries),
          );
          return;
        } catch (e) {
          if (isFailFastPipelineError(e)) throw e;

          // Whole-job spend guard: maxBudgetUsd is a cap across ALL attempts
          // (the in-pipeline check only gates rewrites). An unset/0 cap means
          // uncapped — the attempt backstop above is then the only bound.
          if (maxBudgetUsd !== undefined && maxBudgetUsd > 0) {
            const pricing = await this.resolvePricing(clientKey);
            if (pricing) {
              const spentSoFar = calculateCost(totalUsage, pricing);
              if (spentSoFar >= maxBudgetUsd) {
                throw new Error(
                  `spend cap reached after ${attempt} attempt(s): spent $${spentSoFar.toFixed(4)} meets the ` +
                    `$${maxBudgetUsd.toFixed(4)} whole-job cap; failing instead of restarting the pipeline.`,
                  { cause: e },
                );
              }
            }
          }

          if (attempt >= MAX_JOB_ATTEMPTS) {
            throw new Error(
              `Draft pipeline failed after ${MAX_JOB_ATTEMPTS} attempts. Last error: ${(e as Error).message}`,
              { cause: e },
            );
          }

          await this.logAttemptRegressionBestEffort(jobId, writerSlug, site, topic, totalUsage, attempt, e);

          const backoffMs = Math.min(JOB_RETRY_MAX_BACKOFF_MS, jobRetryBaseDelayMs() * 2 ** (attempt - 1));
          this.jobs.update(jobId, {
            status: DraftJobStatus.RESEARCHING,
            currentPhase: 'pipeline-retry',
            phaseDetail:
              `pipeline attempt ${attempt} of up to ${MAX_JOB_ATTEMPTS} failed: ${(e as Error).message.slice(0, 200)}; ` +
              `retrying after ${(backoffMs / 1000).toFixed(0)}s (completed research is reused, not re-run)`,
            phaseStartedAt: Date.now(),
            usage: { ...totalUsage },
          });
          this.jobs.appendLog(
            jobId,
            'warn',
            `Pipeline attempt ${attempt} failed: ${(e as Error).message.slice(0, 200)} — retrying in ${(backoffMs / 1000).toFixed(0)}s (research is reused)`,
          );
          this.logger.warn(
            { err: (e as Error).message, writerSlug, jobId, attempt, nextAttempt: attempt + 1, backoffMs },
            'Draft pipeline attempt failed; retrying (completed research will be reused from the bundle cache)',
          );
          await sleep(backoffMs);
        }
      }
    } catch (e) {
      this.logger.error(
        { err: (e as Error).message, writerSlug, jobId, totalUsage },
        'Draft job failed',
      );
      this.jobs.update(jobId, {
        status: DraftJobStatus.FAILED,
        errorMessage: (e as Error).message,
        completedAt: new Date().toISOString(),
        usage: totalUsage,
        currentPhase: 'failed',
        phaseDetail: (e as Error).message,
        phaseStartedAt: Date.now(),
      });
      this.jobs.appendLog(jobId, 'error', `Job FAILED: ${(e as Error).message}`);
    } finally {
      await this.jobs.clearArtifacts(jobId);
      await this.writeShipManifestBestEffort(jobId);
      await this.logRegressionBestEffort(jobId);
    }
  }

  /**
   * One full pipeline attempt (batch B3): everything from the RESEARCHING
   * transition through the COMPLETED update, exactly as before the never-
   * fail loop existed. Errors propagate to run()'s job-level retry loop —
   * the old FAILED handling moved there so a restartable failure no longer
   * terminates the job. Hard steps (LLM draft, EQ scoring, LLM revise) run
   * through runStepWithRestart (B2); everything best-effort (insights,
   * claim verifiers, span repair, manifest/regression writes) keeps its
   * existing must-not-fail-the-job guards untouched.
   */
  private async runPipelineAttempt(
    jobId: string,
    writerSlug: string,
    site: string,
    topic: string,
    maxBudgetUsd: number | undefined,
    editorGuidance: EditorGuidance | undefined,
    totalUsage: { inputTokens: number; outputTokens: number },
    clientKey: string | undefined,
    targetQuery: string | undefined,
    secondaryQueries: string[] | undefined,
  ): Promise<void> {
      this.jobs.update(jobId, {
        status: DraftJobStatus.RESEARCHING,
        // Persist the request context up front — the ship manifest written
        // at completion needs writerSlug/site/topic without re-plumbing.
        writerSlug,
        site,
        topic,
        targetQuery: targetQuery ?? null,
        // Already normalized by start/runAndWait — the job record and every
        // consumer (landscape, prompt, metrics) see the same list.
        secondaryQueries: secondaryQueries ?? [],
        currentPhase: 'resolving-persona',
        phaseDetail: `resolving writer-persona for ${writerSlug}`,
        phaseStartedAt: Date.now(),
      });

      const persona = await this.getPersona.execute(writerSlug);
      this.jobs.appendLog(jobId, 'info', `Writer persona resolved for ${writerSlug} (${persona.articleCount} sampled articles)`);

      // Pre-flight gate 1: site EQ threshold. Hard block — throws
      // WriterNoSiteThresholdError if no calibrated threshold file exists
      // for this site. Without this, the rewrite loop silently degrades
      // (no threshold = EQ-score-driven rewrite trigger never fires, only
      // voice-drift does), producing drafts that appear to have cleared
      // a bar that doesn't exist. Surface the prereq instead. The gate
      // returns the persisted threshold verbatim — we reuse it below for
      // the rewrite loop instead of re-fetching, and inspect it here for
      // the small-sample (lowConfidence) provision.
      const threshold = await this.gateSiteThreshold.execute(site);
      this.jobs.appendLog(
        jobId,
        'info',
        `Site threshold loaded for ${site}: overall bar ${threshold.overallThreshold.toFixed(1)} (sample ${threshold.sampleSize}${threshold.lowConfidence ? ', low confidence' : ''})`,
      );

      // Pre-flight gate 2: persona-collapse (cross-writer twin check).
      // INFORMATIONAL ONLY — never throws. When the verdict file exists
      // and this writer is in a flagged pair, returns a 'warn' result
      // whose `message` we surface in DraftJob.warning so the operator
      // (and downstream editorial review) see the signal. When the
      // verdict file doesn't exist yet ('unchecked') or this writer
      // isn't in any flagged pair ('pass'), proceeds silently.
      const personaCollapse = await this.gatePersonaCollapse.execute(site, writerSlug);
      let personaCollapseWarning: string | null = null;
      if (personaCollapse.status === 'warn') {
        personaCollapseWarning = personaCollapse.message;
        this.logger.warn(
          { site, writerSlug, pairedWith: personaCollapse.pairedWith },
          'Persona-collapse guard flagged this writer for being statistically paired with another; draft will proceed',
        );
      } else if (personaCollapse.status === 'unchecked') {
        this.logger.debug(
          { site, writerSlug },
          'Persona-collapse guard has not been run for this site yet; proceeding without persona-collapse warning (eq-ce check-persona-collapse to seed)',
        );
      }

      // Soft issues accumulate on the job's warning field — several can
      // coexist on one job.
      let warning: string | null = personaCollapseWarning;

      // Small-sample calibration provision (informational only — NOT a gate
      // change): a threshold calibrated from 5-14 real articles is flagged
      // lowConfidence by CalibrateSiteThresholdUseCase. The bar is noisy,
      // so the operator must see it on the job, never as a silent default.
      const smallSampleWarning =
        threshold.lowConfidence === true
          ? `Site threshold calibrated from a small sample (${threshold.sampleSize} articles < 15) — the quality bar ` +
            'may be noisy; re-run Calibrate Site Threshold as the site grows'
          : null;
      if (smallSampleWarning) {
        this.logger.warn(
          { site, sampleSize: threshold.sampleSize },
          'Site threshold was calibrated from a small sample; draft will proceed but the quality bar may be noisy',
        );
        warning = warning ? `${warning}; ${smallSampleWarning}` : smallSampleWarning;
      }

      this.jobs.update(jobId, {
        status: DraftJobStatus.DRAFTING,
        warning,
        currentPhase: 'llm-drafting',
        phaseDetail: `drafting attempt 1 of up to ${MAX_REWRITES + 1} (writer=${writerSlug}, site=${site})`,
        phaseStartedAt: Date.now(),
      });
      if (warning) this.jobs.appendLog(jobId, 'warn', warning);
      if (targetQuery) this.jobs.appendLog(jobId, 'info', `Target query: "${targetQuery}" — measuring the live SERP before drafting`);

      // Mechanism A, step 3: measure the live SERP for the target query
      // before drafting (best-effort — null landscape degrades to
      // query-only SEO metrics, never to a failed job). A2: the
      // normalized secondary keyword list rides along; each gets its own
      // measurement and the draft's landscape is the rank-preserving union.
      const serpLandscape = targetQuery
        ? await this.resolveSerpLandscapeBestEffort(jobId, targetQuery, secondaryQueries)
        : null;

      const request: DraftArticleRequest = {
        topic,
        site,
        // The blog/site this draft is for: the adapter resolves its own LLM
        // config (setClientLlmConfig) over the env defaults. undefined when
        // no client matches this job's blogUuid/site — env default applies.
        clientKey,
        personaDescription: persona.description,
        // Persona hardening: the writer's measured raw-unit targets
        // (words/sentence, rates per 200 words) render as the MEASURED
        // VOICE TARGETS block next to the prose description.
        voiceTargets: persona.voiceTargets,
        // Per-writer em-dash cap (Ticket 4): scales the cadence block's
        // hard em-dash rule based on the writer's actual corpus density.
        // When the persona store has < MIN_ARTICLES_FOR_EM_DASH_DENSITY
        // articles, GetWriterPersonaUseCase already fell back to
        // DEFAULT_EM_DASH_DENSITY_PER_200_WORDS so we always have a value.
        emDashDensityPer200Words: persona.emDashDensityPer200Words,
        // Citation-habit signal: soft prompt guidance about external
        // links, from the writer's corpus. null → the prompt renders a
        // generic line instead of a number.
        externalLinksPerArticle: persona.externalLinksPerArticle,
        // Pin the model's "today" to the real run date so it cannot
        // free-style relative framings ("as of mid-October") that drift
        // from the actual calendar (observed on real drafts, 2026-10).
        asOfDate: new Date().toISOString().slice(0, 10),
        // Assignment-brief wiring: the fact-anchor/key-fact bullets (with
        // their inline Source: citations stripped) feed the prompt's
        // PRE-VERIFIED KEY FACTS block; every URL the brief lists feeds
        // REQUIRED SOURCES (operator-vetted URLs exempt from the
        // retrieval-only link rule). Both prompt blocks render only when
        // non-empty, so plain-topic jobs pass empty arrays harmlessly.
        verifiedFacts: extractVerifiedFactLines(topic),
        requiredSources: extractBriefUrls(topic),
        // Mechanism A: the optional ranking target. When set, the measured
        // SERP landscape for the query rides the request so the prompt's
        // TARGET QUERY + SERP LANDSCAPE block renders measured evidence
        // (top-ranking subtopics/entities), and the scoring context below
        // scores the draft deterministically against query + SERP.
        targetQuery,
        secondaryQueries,
        serpLandscape,
      };
      // SEO scoring context for every scoreArticle call in this attempt —
      // null when the job has no target query (scoring then behaves exactly
      // as before Mechanism A).
      const seoContext: SeoScoringContext | null = targetQuery
        ? {
            targetQuery,
            // Omitted (not []) when the job has no secondaries — a
            // single-keyword job's scoring context stays byte-identical
            // to pre-A2, so existing callers and cached artifacts see
            // no new field they never asked for.
            ...(secondaryQueries && secondaryQueries.length > 0 ? { secondaryQueries } : {}),
            serpLandscape,
          }
        : null;
      // Research bundle: the expensive half of the LLM pipeline (tool loop +
      // claim-ledger extraction) captured once per job and reused across
      // step restarts (B2) and pipeline attempts (B3). A write-phase failure
      // therefore re-runs only the write, not minutes of research. Cache hit
      // requires the request fingerprint to match; the adapter separately
      // refuses a bundle whose model no longer matches the configured one.
      const requestFingerprint = fingerprintResearchRequest(request);
      const cachedBundle = (await this.jobs.getArtifact(jobId, 'researchBundle')) as ResearchBundle | undefined;
      let bundle: ResearchBundle | undefined =
        cachedBundle && cachedBundle.fingerprint === requestFingerprint ? cachedBundle : undefined;
      if (bundle) {
        this.jobs.update(jobId, {
          currentPhase: 'llm-drafting',
          phaseDetail: 'reusing completed research from an earlier attempt; writing the draft',
          phaseStartedAt: Date.now(),
        });
        this.jobs.appendLog(jobId, 'info', 'Research cache hit — reusing the completed research bundle, writing the draft');
        this.logger.info({ jobId }, 'Research bundle cache hit; skipping the research tool loop');
      } else if (typeof this.llm.research === 'function') {
        this.jobs.update(jobId, {
          currentPhase: 'llm-research',
          phaseDetail: `researching sources for: ${topic.slice(0, 80)}`,
          phaseStartedAt: Date.now(),
        });
        this.jobs.appendLog(jobId, 'info', `Researching sources for: ${topic.slice(0, 80)}`);
        bundle = await this.runStepWithRestart(jobId, 'llm-research', () =>
          (this.llm.research as (req: DraftArticleRequest) => Promise<ResearchBundle>)(request),
        );
        // ORDERING INVARIANT (sentinel review WARN 2026-10-27): the bundle is
        // cached BEFORE its usage is accounted, and usage is keyed to
        // PRODUCTION (cache miss), never consumption. saveArtifact's
        // persistence is best-effort by contract — the in-memory slot is set
        // synchronously before any DB/disk write can fail — and addUsage is
        // pure arithmetic on totalUsage, so the only event that re-runs the
        // tool loop on retry is a crash inside research() itself. A cache hit
        // adds no bundle usage — the producing attempt already accounted it
        // into totalUsage, which is shared across all B3 attempts — so a
        // reused bundle is accounted exactly once, never doubled, never
        // missed.
        await this.jobs.saveArtifact(jobId, 'researchBundle', bundle);
        if (bundle.usage) {
          addUsage(totalUsage, bundle.usage);
        } else {
          // usage is optional on ResearchBundle, but a missing stamp is a
          // cost-accounting gap, not a free pass: the research-half tokens
          // are unaccounted for this job either way, so say so loudly rather
          // than silently under-report (sentinel review WARN 2026-10-27).
          this.logger.warn(
            { jobId },
            'Research bundle carries no usage field; research-half tokens are NOT accounted for this job — the adapter should stamp usage on every bundle it produces',
          );
        }
      }
      let result: DraftArticleResult = bundle
        ? await this.runStepWithRestart(jobId, 'llm-drafting', () => this.llm.draftArticle(request, bundle))
        : await this.runStepWithRestart(jobId, 'llm-drafting', () => this.llm.draftArticle(request));
      addUsage(totalUsage, result.usage);
      this.jobs.appendLog(jobId, 'info', `Draft written — ${result.body.split(/\s+/).length} words, title: "${result.title}"`);
      // The model's own uncertainty list (review-directed escape hatch):
      // claims it could not verify are routed to a human instead of being
      // guessed into the article. Surface them as a job warning so the
      // operator sees them before publishing.
      if (result.unresolved && result.unresolved.length > 0) {
        this.logger.warn({ jobId, unresolved: result.unresolved }, 'Draft contains unresolved claims flagged by the model');
        const unresolvedWarning = `model flagged ${result.unresolved.length} unresolved claim(s) for human review`;
        warning = warning ? `${warning}; ${unresolvedWarning}` : unresolvedWarning;
        this.jobs.update(jobId, { warning });
      }
      // Round-2 external review: the claim ledger is validated IN CODE
      // (claim-ledger-validation.ts) instead of trusted as self-attested.
      // Derived entries are written by code from the recorded tool calls
      // and merged in; the model's tiers are overridden by the domain
      // allowlist; a missing ledger or high-severity findings set
      // ledgerStatus and route the piece to human review (no more silent
      // fail-open).
      let fabricatedLedgerSources = false;
      {
        const derivedEntries = buildDerivedLedgerEntries(result.deterministicToolCalls ?? []);
        const mergedLedger = [...(result.claimLedger ?? []), ...derivedEntries].filter(
          (claim, index, all) => all.findIndex((c) => c.source_url === claim.source_url && c.claim === claim.claim) === index,
        );
        const retrievedUrls = new Set<string>([
          ...result.sources,
          ...(result.searchEvidence ?? []).map((e) => e.url),
          ...derivedEntries.map((c) => c.source_url),
        ]);
        const validation = validateClaimLedger(mergedLedger, {
          retrievedUrls,
          deterministicToolCalls: result.deterministicToolCalls ?? [],
        });
        const ledgerStatus: 'ok' | 'ledger_missing' | 'validation_failed' =
          mergedLedger.length === 0 ? 'ledger_missing' : validation.valid ? 'ok' : 'validation_failed';
        result = {
          ...result,
          claimLedger: mergedLedger.length > 0 ? validation.claims : result.claimLedger,
          ledgerStatus,
        };
        let ledgerWarning: string | null = null;
        if (ledgerStatus === 'ledger_missing') {
          this.logger.warn({ jobId }, 'Draft has no claim ledger; routing to human review');
          ledgerWarning = 'claim ledger missing after reprompt; draft requires human review before publishing';
        } else if (ledgerStatus === 'validation_failed') {
          const high = validation.findings.filter((f) => f.severity === 'high');
          // A source_url that was never retrieved is treated as fabricated
          // (first live catch: job b7daedde, 2026-10). That class is a hard
          // hold: no automated step may repair a citation the pipeline can
          // prove was invented, so it is never offered to span repair.
          fabricatedLedgerSources = high.some((f) => f.code === 'source_url_not_retrieved');
          this.logger.warn({ jobId, findings: high }, 'Claim ledger failed code validation');
          ledgerWarning = `claim ledger failed validation (${high.length} high-severity finding(s): ${high
            .slice(0, 3)
            .map((f) => f.reason)
            .join('; ')}); draft requires human review before publishing`;
        }
        if (result.toolBudgetExhausted) {
          const budgetWarning = 'tool budget exhausted; model was forced to a final answer without finishing its research — review before publishing';
          this.logger.warn({ jobId }, budgetWarning);
          ledgerWarning = ledgerWarning ? `${ledgerWarning}; ${budgetWarning}` : budgetWarning;
        }
        if (ledgerWarning) {
          warning = warning ? `${warning}; ${ledgerWarning}` : ledgerWarning;
          this.jobs.update(jobId, { warning });
        }
      }
      // Capture the search evidence ONCE, from the initial draft, as the
      // BASE copy surface for every plagiarism check in this run — the
      // goalposts must not move: an attempt is always checked against what
      // the model had seen when it wrote. Revisions can still widen the
      // surface: when a revise pass runs web_search of its own (the
      // adapters record any tool-loop searches on the revised result), its
      // new evidence is UNIONED in below — a revision that copies from a
      // newly fetched source must not escape the gate either.
      const searchEvidence: Array<{ url: string; content: string }> = [...(result.searchEvidence ?? [])];
      // Operator-facing source list, UNIONED across every attempt (same
      // philosophy as the evidence union below). The winning attempt's own
      // result.sources can be empty — a rewrite that needed no new research
      // legitimately retrieves nothing — and shipping only that attempt's
      // list produced manifests with sources: [] despite a well-researched
      // job (live: 05416a5f / b7daedde, 2026-10). The union is what the
      // pipeline actually saw across the whole run.
      const accumulatedSources = new Set<string>(result.sources);
      // Research-collapse pre-write gate (live: bb4727bd, 2026-10 — the run
      // retrieved nothing, every claim was ungrounded, and the pipeline
      // still scored and rewrote the draft as if research had happened).
      // When the unioned evidence is EMPTY there is nothing to ground,
      // copy-check, or cite against — rewriting can only reshuffle invented
      // content. Deliberately NOT a job failure: the draft text may still
      // be useful to a human, so the job completes with a loud warning
      // and the score-driven rewrite loop is skipped. Revisions can't cure
      // a collapse anyway: the model can't re-search inside reviseArticle.
      const researchCollapsed = searchEvidence.length === 0;
      if (researchCollapsed) {
        const collapseWarning =
          'RESEARCH COLLAPSED: the run retrieved zero source evidence, so every factual claim is ungrounded. ' +
          'Do not publish without manual research and sourcing.';
        warning = warning ? `${warning}; ${collapseWarning}` : collapseWarning;
        this.jobs.update(jobId, { warning });
        this.logger.warn({ writerSlug, jobId }, collapseWarning);
      }
      // Absence-claim sweep (live failure: iOS 27.2 draft, 2026-11 — a
      // topic-only draft asserted "no confirmed release date", "no beta
      // could be verified" and "no features to report" weeks after the
      // update shipped, and every existing gate passed: they all examine
      // claims that CARRY evidence — cited URLs, numbers, ledger entries.
      // An absence claim has none of those, so a model whose knowledge
      // ends before the event reads its own ignorance as fact. The sweep
      // extracts absence-asserting sentences IN CODE and one judge call
      // compares each against the retrieved evidence; contradictions feed
      // the rewrite loop below and survivors hold the job. Best-effort
      // like the claim-verification passes: a sweep failure logs and
      // continues. Skipped when research collapsed (nothing to check
      // against).
      let absenceContradictions = researchCollapsed
        ? []
        : await this.sweepAbsenceClaims(jobId, result.body, searchEvidence, totalUsage);
      // Targeted span repair (operator review, 2026-10): when the
      // deterministic layers flag specific sentences — verbatim plagiarism
      // spans, contradicted claims, unretrieved citation links — repair
      // those sentences in place via ONE fresh-context call whose
      // replacements code splices back deterministically, instead of
      // burning a whole rewrite to fix one sentence. Runs BEFORE the
      // score-driven loop so a repaired draft can clear the plagiarism
      // gate without any rewrite. Budget: exactly one repair batch + one
      // deterministic re-check; anything still flagged holds for a human.
      // Skipped entirely when research collapsed (nothing to repair
      // against) or the adapter doesn't implement repairSpans (fallback:
      // the existing rewrite-feedback path). Best-effort like the
      // claim-verification passes: a failure here logs and continues.
      let repairWarning: string | null = null;
      let repairFailed = false;
      let claimVerifyPreempted = false;
      if (!researchCollapsed && this.llm.repairSpans && this.llm.verifyClaims) {
        try {
          const initialPlagiarism = checkPlagiarism(result.body, searchEvidence);
          const initialConsistency = checkConsistency(result.body, result.claimLedger, searchEvidence);
          if (!initialPlagiarism.passed || initialConsistency.unretrievedLinks.length > 0) {
            // One fresh-context verifier call feeds BOTH the repair batch
            // (contradicted claims become repair units) and, later, the
            // rewrite loop's fact-check feedback slot if a rewrite fires.
            const verification = await this.llm.verifyClaims(
              result.taggedBody ?? result.body,
              result.claimLedger ?? [],
              searchEvidence,
            );
            addUsage(totalUsage, verification.usage);
            claimVerifyPreempted = true;
            const units = collectSpanRepairUnits(result.body, {
              plagiarism: initialPlagiarism,
              verification,
              consistency: initialConsistency,
            });
            if (units.length > 0) {
              const repairResult = await this.llm.repairSpans(units);
              addUsage(totalUsage, repairResult.usage);
              const spliced = spliceRepairs(result.body, units, repairResult.repairs);
              if (spliced.repaired > 0) {
                result = { ...result, body: spliced.body, taggedBody: undefined };
              }
              const recheckPlagiarism = checkPlagiarism(result.body, searchEvidence);
              const recheckConsistency = checkConsistency(result.body, result.claimLedger, searchEvidence);
              if (spliced.failed > 0 || !recheckPlagiarism.passed || recheckConsistency.unretrievedLinks.length > 0) {
                repairFailed = true;
                repairWarning =
                  `SPAN REPAIR INCOMPLETE: ${spliced.failed} of ${units.length} flagged sentence(s) could not be ` +
                  'repaired, or still fail the re-check after the single allowed repair batch. Human review required; ' +
                  'do not publish without fixing the remaining flagged sentence(s).';
                this.logger.warn({ jobId, units: units.length, repaired: spliced.repaired, failed: spliced.failed }, repairWarning);
              }
            }
          }
        } catch (e) {
          this.logger.warn(
            { err: (e as Error).message, jobId },
            'Span repair failed; falling back to the rewrite-feedback path (best-effort)',
          );
          repairWarning = null;
          repairFailed = false;
          claimVerifyPreempted = false;
        }
      }
      // Plagiarism gate: deterministic verbatim-overlap check against the
      // search evidence the model was actually shown. A flagged draft
      // forces a rewrite even when the EQ score and voice-match both
      // pass — copied text is a ship-stopper, not a score deduction.
      let plagiarism = checkPlagiarism(result.body, searchEvidence);
      const plagiarismHistory: boolean[] = [plagiarism.passed];
      // One entry per attempt (index 0 = original), parallel to scoreHistory/voiceMatchHistory —
      // needed so the best-attempt pick below can retrieve the FULL result (not just its score)
      // for whichever attempt actually wins, not necessarily the last one tried.
      const resultHistory: DraftArticleResult[] = [result];

      // The site threshold was already fetched by DraftGateSiteThresholdUseCase
      // above, which guarantees it is non-null for any caller that got past the
      // gate. If you ever bypass the gate (you shouldn't), restore a
      // getThreshold.execute(site) fetch here and the conditional verdict below.
      this.jobs.update(jobId, {
        status: DraftJobStatus.SCORING,
        currentPhase: 'eq-scoring',
        phaseDetail: `scoring attempt 1 of up to ${MAX_REWRITES + 1} (15 operator-visible mechanical metrics + 1 internal cv signal + 1 LLM judge)`,
        phaseStartedAt: Date.now(),
      });

      // The scoring input carries the publication context so the
      // external_link_count metric can exclude the blog's own host (batch
      // B4). `{ ...result, site }` never mutates the attempt's own record.
      let score = await this.runStepWithRestart(jobId, 'eq-scoring', () =>
        this.scoring.scoreArticle({ ...result, site }, writerSlug, { seo: seoContext }),
      );
      addUsage(totalUsage, score.usage);
      this.jobs.appendLog(
        jobId,
        'info',
        `EQ score (attempt 1): overall ${score.overallScore.toFixed(1)} vs bar ${threshold ? threshold.overallThreshold.toFixed(1) : 'n/a'}`,
      );
      const scoreHistory: ArticleScore[] = [score];
      let rewriteCount = 0;
      let budgetStopWarning: string | null = null;
      // Phase 4 per-claim verifier → targeted rewrite feedback. The
      // verifier runs at most ONCE for feedback purposes (the first time a
      // rewrite is actually about to happen), and the derived feedback is
      // injected into at most ONE rewrite iteration — a fact-check pass is
      // an additional feedback source, not a standing rewrite trigger, and
      // stacking it every loop would let it swamp the score/voice feedback.
      let claimFeedbackAttempted = false;
      let claimFeedback: string | null = null;
      let claimFeedbackInjected = false;
      // Computed up front (not just once at the very end) so the critic loop below can
      // react to it — EQ-CE-12's own AC says this signal is "for downstream consumption
      // by the critic loop (P3-3)"; a drift-flagged draft that already clears the EQ
      // score would otherwise ship completely unchanged, since nothing else would ever
      // catch "doesn't sound like this writer" on its own.
      let voiceMatch = scoreVoiceMatch(result.body, persona);
      const voiceMatchHistory: VoiceMatchResult[] = [voiceMatch];
      // null whenever this site has no calibrated threshold yet — NOT the same as "passes".
      // The loop below must keep working on voice-drift alone in that case, not skip
      // rewriting entirely just because there's no EQ score to anchor it to.
      let verdict: ThresholdVerdict | null = threshold ? evaluateThreshold(score, threshold) : null;
      const verdictHistory: (ThresholdVerdict | null)[] = [verdict];

      let pricing: ModelPricing | null = null;
      if (maxBudgetUsd !== undefined) {
        pricing = await this.resolvePricing(clientKey);
        if (!pricing) {
          this.logger.warn(
            { writerSlug, maxBudgetUsd },
            'maxBudgetUsd was set but no real pricing data is available for the active LLM provider/model — the rewrite loop will not be budget-capped',
          );
        }
      }

      // Batch B4: the loop condition is split into independent budgets so
      // one class of defect cannot starve another, and a class that clears
      // stops spending:
      //   - QUALITY (EQ threshold, voice drift, cadence pass-bar — including
      //     em_dash_density since batch B4): up to MAX_REWRITES revisions.
      //   - PLAGIARISM: up to MAX_PLAGIARISM_REPAIRS dedicated repairs, on
      //     top of (not double-counting) quality revisions — a revision that
      //     addresses both consumes one slot from EACH budget. Unresolved
      //     plagiarism after the cap throws a retryable error below; the job
      //     must never COMPLETE with copied text.
      //   - AI HALLMARKS (banned phrases / hard mirror): up to
      //     MAX_HALLMARK_REPAIRS revisions, independent of the quality
      //     budget. On exhaustion the job still completes, but it carries
      //     a 'hallmark-fail' hold below (text may be salvageable by a
      //     human; it must not ship until cleared).
      //   - TECHNICAL ACCURACY (absolute language in procedure sentences,
      //     how-to sections missing a confirm/fallback step): up to
      //     MAX_TECH_ACCURACY_REPAIRS revisions, same soft-on-exhaustion
      //     shape as hallmarks: completes with a 'technical-accuracy-fail'
      //     hold the ship paths refuse.
      //   - EXTERNAL LINKS shortfall: rides the quality budget (a link-count
      //     gap is a quality defect, not a ship-stopper class of its own).
      // TOTAL: whatever the budgets above allow, MAX_TOTAL_REVISIONS hard-caps
      // the loop's iteration count so combined defect classes can never run
      // the pipeline for more than 4 revisions in one attempt.
      // Deliberately NOT gated on `threshold` existing: a site with no
      // calibrated threshold yet must still be able to rewrite a
      // drift-flagged or hallmarked draft.
      let plagiarismRepairs = 0;
      let hallmarkRepairs = 0;
      let techAccuracyRepairs = 0;
      let aiHallmarks = findAiHallmarkHits(result.body);
      // The gate's "passed" is true when there is nothing to check, so a
      // plain-news body is not loop-triggering; only actual hits are.
      let techAccuracy = checkTechnicalAccuracy(result.body);
      // From the real adapter this metric is always present; null means
      // "scoring input did not carry it" (legacy/mocked scoring), in which
      // case the link condition stays inert rather than looping forever.
      let externalLinkCount = score.metrics.find((m) => m.name === 'external_link_count')?.rawValue ?? null;
      // Mechanism A: serp_subtopic_coverage's normalized score; null when the
      // job has no target query or no measured landscape — the seoShort
      // condition stays inert, same shape as externalLinkCount above.
      let seoCoverageScore = score.metrics.find((m) => m.name === 'serp_subtopic_coverage')?.normalizedScore ?? null;
      while (!researchCollapsed) {
        const qualityFailing =
          (verdict !== null && !verdict.passes) ||
          voiceMatch.driftStatus === 'flagged' ||
          !score.passBarResult.pass;
        const plagiarismFailing = !plagiarism.passed;
        const hallmarkFailing = aiHallmarks.length > 0;
        const techAccuracyFailing = !techAccuracy.passed;
        const linksShort = externalLinkCount !== null && externalLinkCount < MIN_EXTERNAL_LINKS;
        const seoShort = seoCoverageScore !== null && seoCoverageScore < SEO_COVERAGE_FLOOR;
        const continueQuality = qualityFailing && rewriteCount < MAX_REWRITES;
        const continuePlagiarism = plagiarismFailing && plagiarismRepairs < MAX_PLAGIARISM_REPAIRS;
        const continueHallmarks = hallmarkFailing && hallmarkRepairs < MAX_HALLMARK_REPAIRS;
        const continueTechAccuracy = techAccuracyFailing && techAccuracyRepairs < MAX_TECH_ACCURACY_REPAIRS;
        const continueLinks = linksShort && rewriteCount < MAX_REWRITES;
        const continueSeo = seoShort && rewriteCount < MAX_REWRITES;
        const absenceFailing = absenceContradictions.length > 0;
        const continueAbsence = absenceFailing && rewriteCount < MAX_REWRITES;
        if (rewriteCount >= MAX_TOTAL_REVISIONS) {
          this.jobs.appendLog(
            jobId,
            'warn',
            `Revision cap reached (${MAX_TOTAL_REVISIONS} total revisions across all defect budgets) — completing with the best attempt so far`,
          );
          break;
        }
        if (!continueQuality && !continuePlagiarism && !continueHallmarks && !continueTechAccuracy && !continueLinks && !continueSeo && !continueAbsence) break;

        if (pricing && maxBudgetUsd !== undefined) {
          const spentSoFar = calculateCost(totalUsage, pricing);
          if (spentSoFar >= maxBudgetUsd) {
            budgetStopWarning = `Stopped rewriting after ${rewriteCount} of up to ${MAX_REWRITES} attempts: reached the $${maxBudgetUsd.toFixed(4)} budget cap (spent $${spentSoFar.toFixed(4)}) — completing with the best attempt so far, not silently pretending success.`;
            this.logger.warn(
              { writerSlug, spentSoFar, maxBudgetUsd, rewriteCount },
              budgetStopWarning,
            );
            break;
          }
        }

        rewriteCount++;
        if (plagiarismFailing) plagiarismRepairs++;
        if (hallmarkFailing) hallmarkRepairs++;
        if (techAccuracyFailing) techAccuracyRepairs++;
        const failureReasons: string[] = [];
        if (verdict !== null && !verdict.passes) failureReasons.push('failed the EQ threshold');
        if (voiceMatch.driftStatus === 'flagged')
          failureReasons.push("voice drifted from the writer's own norm");
        if (!score.passBarResult.pass)
          failureReasons.push(`failed the cadence pass-bar (${score.passBarResult.failures.map((f) => f.metric).join(', ')})`);
        if (!plagiarism.passed)
          failureReasons.push(`copied ${plagiarism.spans.length} passage(s) verbatim from research sources`);
        if (aiHallmarks.length > 0)
          failureReasons.push(`contains ${aiHallmarks.length} AI-hallmark phrase/construction hit(s)`);
        if (techAccuracyFailing)
          failureReasons.push(
            `failed the technical accuracy gate (${techAccuracy.absoluteLanguageHits.length} absolute-language hit(s), ` +
              `${techAccuracy.howToGaps.length} how-to section(s) missing required step(s), ` +
              `${techAccuracy.missingPrerequisites.length} how-to section(s) with no prerequisites/scope, ` +
              `${techAccuracy.timeDecayHits.length} time-relative phrase(s))`,
          );
        if (linksShort)
          failureReasons.push(`links out only ${externalLinkCount} time(s), below the ${MIN_EXTERNAL_LINKS}-external-link target`);
        if (seoShort)
          failureReasons.push(`covers only ${seoCoverageScore!.toFixed(0)}/100 of the SERP consensus subtopics (floor ${SEO_COVERAGE_FLOOR})`);
        if (absenceFailing)
          failureReasons.push(
            `asserted ${absenceContradictions.length} absence claim(s) that the evidence contradicts`,
          );
        this.logger.warn(
          {
            writerSlug,
            attempt: rewriteCount,
            overallScore: score.overallScore,
            failedCategories: verdict?.failedCategories ?? [],
            driftStatus: voiceMatch.driftStatus,
            distanceSigma: voiceMatch.distanceSigma,
            plagiarismRepairs,
            hallmarkRepairs,
            techAccuracyRepairs,
          },
          `Draft ${failureReasons.join(' and ')}; rewriting`,
        );
        this.jobs.update(jobId, {
          status: DraftJobStatus.REVISING,
          rewriteCount,
          currentPhase: 'rewriting',
          phaseDetail: `rewriting revision ${rewriteCount} (quality cap ${MAX_REWRITES}, plagiarism repairs ${plagiarismRepairs}/${MAX_PLAGIARISM_REPAIRS}, hallmark repairs ${hallmarkRepairs}/${MAX_HALLMARK_REPAIRS}, tech-accuracy repairs ${techAccuracyRepairs}/${MAX_TECH_ACCURACY_REPAIRS})${
            score != null
              ? `, current overall=${score.overallScore.toFixed(1)}${
                  threshold != null ? `, threshold=${threshold.overallThreshold.toFixed(1)}` : ''
                }`
              : ''
          }`,
          phaseStartedAt: Date.now(),
        });
        this.jobs.appendLog(jobId, 'warn', `Attempt ${rewriteCount} failed (${failureReasons.join(' and ')}); rewriting — revision ${rewriteCount}`);

        // Phase 4: on the first rewrite iteration, run the independent
        // per-claim verifier against the current attempt and turn its
        // failed verdicts into targeted feedback for THIS revision. Best-
        // effort like the post-loop pass: a verifier failure logs and
        // continues without the extra feedback. Skipped when the span-
        // repair stage already ran the verifier this job (its verdicts
        // describe the pre-repair body; injecting them now could make the
        // reviser churn already-repaired sentences).
        if (!claimFeedbackAttempted && this.llm.verifyClaims && !claimVerifyPreempted) {
          claimFeedbackAttempted = true;
          try {
            const verification = await this.llm.verifyClaims(result.taggedBody ?? result.body, result.claimLedger ?? [], searchEvidence);
            addUsage(totalUsage, verification.usage);
            claimFeedback = buildClaimRevisionFeedback(verification.verdicts);
          } catch (e) {
            this.logger.warn(
              { err: (e as Error).message, jobId },
              'In-loop claim verification for rewrite feedback failed; continuing without it (best-effort)',
            );
          }
        }
        const claimFeedbackSection = claimFeedback && !claimFeedbackInjected ? claimFeedback : null;
        if (claimFeedbackSection) claimFeedbackInjected = true;

        // Batch B4: targeted feedback blocks. The em-dash block quotes the
        // offending sentences (pass-bar reason alone names only the
        // density); the AI-hallmark block quotes spans + rule names; the
        // evidence-consistency block turns the previously report-only
        // deterministic checks into numbered fix items for this revision.
        const emDashFailure = score.passBarResult.failures.find((f) => f.metric === 'em_dash_density');
        const feedback = [
          buildRewriteFeedback(score, verdict, threshold, voiceMatch, editorGuidance),
          emDashFailure
            ? buildEmDashFeedback(
                emDashFailure.observedValue,
                CADENCE_EM_DASH_CEILING,
                findEmDashOffenderSentences(result.body),
              )
            : '',
          plagiarism.passed ? '' : buildPlagiarismFeedback(plagiarism.spans),
          buildAiHallmarkFeedback(aiHallmarks),
          linksShort && externalLinkCount !== null
            ? buildExternalLinksFeedback(externalLinkCount, MIN_EXTERNAL_LINKS)
            : '',
          // Mechanism A: name the SERP subtopics the draft left uncovered
          // plus any query-placement gaps — measured evidence, quoted so the
          // reviser can close exactly those gaps.
          seoShort && seoContext
            ? buildSeoCoverageFeedback({
                targetQuery: seoContext.targetQuery,
                coverageScore: seoCoverageScore ?? 0,
                missingSubtopics: seoContext.serpLandscape
                  ? findMissingSubtopics(result.body, seoContext.serpLandscape.subtopics)
                  : [],
                metrics: score.metrics.filter((m) => m.category === 'SEO' && m.name !== 'metadata_completeness_score'),
                missingSecondaryKeywords: seoContext.secondaryQueries
                  ? partitionSecondaryKeywords(result.body, seoContext.secondaryQueries).missing
                  : [],
              })
            : '',
          buildEvidenceConsistencyFeedback(
            checkEvidenceGrounding(result.body, searchEvidence),
            checkConsistency(result.body, result.claimLedger, searchEvidence),
          ),
          buildTechnicalAccuracyFeedback(techAccuracy),
          absenceFailing ? buildAbsenceClaimFeedback(absenceContradictions) : '',
          claimFeedbackSection,
        ]
          .filter(Boolean)
          .join('\n\n');
        result = await this.runStepWithRestart(jobId, `rewrite ${rewriteCount}`, () =>
          this.llm.reviseArticle(request, result, feedback),
        );
        addUsage(totalUsage, result.usage);
        resultHistory.push(result);
        // Union any newly fetched evidence into the carried copy surface
        // (original evidence never leaves it — see the capture above).
        // Dedupe by url+snippet so the array stays stable across passes
        // when the model re-fetches the same source.
        for (const e of result.searchEvidence ?? []) {
          if (!searchEvidence.some((existing) => existing.url === e.url && existing.content === e.content)) {
            searchEvidence.push(e);
          }
        }
        for (const url of result.sources) accumulatedSources.add(url);

        this.jobs.update(jobId, {
          status: DraftJobStatus.SCORING,
          currentPhase: 're-scoring-after-rewrite',
          phaseDetail: `re-scoring after rewrite attempt ${rewriteCount} (15 operator-visible mechanical metrics + 1 internal cv signal + 1 LLM judge)`,
          phaseStartedAt: Date.now(),
        });
        score = await this.runStepWithRestart(jobId, 're-scoring after rewrite', () =>
          this.scoring.scoreArticle({ ...result, site }, writerSlug, { seo: seoContext }),
        );
        addUsage(totalUsage, score.usage);
        this.jobs.appendLog(
          jobId,
          'info',
          `EQ score (attempt ${rewriteCount + 1}): overall ${score.overallScore.toFixed(1)} vs bar ${threshold ? threshold.overallThreshold.toFixed(1) : 'n/a'}`,
        );
        scoreHistory.push(score);
        verdict = threshold ? evaluateThreshold(score, threshold) : null;
        verdictHistory.push(verdict);
        voiceMatch = scoreVoiceMatch(result.body, persona);
        voiceMatchHistory.push(voiceMatch);
        plagiarism = checkPlagiarism(result.body, searchEvidence);
        plagiarismHistory.push(plagiarism.passed);
        aiHallmarks = findAiHallmarkHits(result.body);
        techAccuracy = checkTechnicalAccuracy(result.body);
        externalLinkCount = score.metrics.find((m) => m.name === 'external_link_count')?.rawValue ?? null;
        seoCoverageScore = score.metrics.find((m) => m.name === 'serp_subtopic_coverage')?.normalizedScore ?? null;
        // Re-sweep the revised body: the contradiction list must describe the
        // attempt currently being evaluated, not the pre-revision draft.
        absenceContradictions = researchCollapsed
          ? []
          : await this.sweepAbsenceClaims(jobId, result.body, searchEvidence, totalUsage);
      }

      // Pick the best attempt actually seen, not just the last one tried — real testing
      // (2026-08-21) showed the loop can regress on its final attempt (fixing one axis at
      // the expense of the other) and, hitting MAX_REWRITES, simply stop there. See
      // pick-best-attempt.ts for the ranking. Falls back cleanly to index 0 when the loop
      // never ran at all (rewriteCount === 0), since every history array always has exactly
      // one entry per attempt including the original.
      const attempts: DraftAttempt[] = scoreHistory.map((s, i) => ({
        score: s,
        verdict: verdictHistory[i],
        voiceMatch: voiceMatchHistory[i],
        plagiarismPassed: plagiarismHistory[i],
      }));
      const bestIndex = pickBestAttemptIndex(attempts);
      if (bestIndex !== attempts.length - 1) {
        this.logger.info(
          { writerSlug, bestIndex, finalIndex: attempts.length - 1, rewriteCount },
          'Returning an earlier rewrite attempt instead of the final one — it scored better overall',
        );
      }
      result = resultHistory[bestIndex];
      score = scoreHistory[bestIndex];
      verdict = verdictHistory[bestIndex];
      voiceMatch = voiceMatchHistory[bestIndex];
      // The best-attempt pick can re-select an earlier result — re-run the
      // gate on whatever actually ships (result was re-synced to
      // resultHistory[bestIndex] above) so the final state is truthful.
      // Uses the carried initial-draft evidence, not result.searchEvidence:
      // see the capture above.
      plagiarism = checkPlagiarism(result.body, searchEvidence);
      // Absence-claim sweep on the best attempt that actually ships — the
      // loop's sweep describes the LAST attempt, but the best-attempt pick
      // above can re-select an earlier result.
      const finalAbsenceContradictions = researchCollapsed
        ? []
        : await this.sweepAbsenceClaims(jobId, result.body, searchEvidence, totalUsage);

      // Batch B4 plagiarism MUST-fix: the job must NEVER reach COMPLETED
      // while verbatim plagiarism is unresolved. Reaching this line with
      // plagiarism still failing means the dedicated MAX_PLAGIARISM_REPAIRS
      // budget is exhausted (the loop above would have continued otherwise)
      // — throw a RETRYABLE-classified LlmError (batch B1 classification) so
      // the job-level never-fail loop restarts the pipeline fresh from
      // RESEARCHING. The B3 MAX_JOB_ATTEMPTS backstop bounds the restarts;
      // after that the job is FAILED, held forever, never shipped.
      if (!plagiarism.passed) {
        throw new LlmError(
          `Verbatim plagiarism unresolved: the best attempt still has ${plagiarism.spans.length} verbatim ` +
            `passage(s) overlapping retrieved sources after ${plagiarismRepairs} dedicated plagiarism repair(s) ` +
            `and ${rewriteCount} total revision(s) in this pipeline attempt. Restarting the pipeline fresh (retryable).`,
          undefined,
          { retryable: true },
        );
      }

      // Deterministic grounding checks (report-only): cited links must
      // come from the retrieved evidence, and multi-digit numbers should
      // appear in some evidence snippet. Runs against the same carried
      // copy surface as the plagiarism gate, on the same best-attempt
      // result. Same philosophy as plagiarism: don't trust the
      // generator, diff the output against what it retrieved.
      const grounding = checkEvidenceGrounding(result.body, searchEvidence);
      const groundingWarning = buildGroundingWarning(grounding);
      if (groundingWarning) {
        this.logger.warn(
          {
            jobId,
            unverifiedUrls: grounding.citations.unverifiedUrls,
            unsupportedNumbers: grounding.numbers.unsupportedNumbers,
          },
          'Grounding check flagged unverified citations/numbers; completing with a report-only warning',
        );
      }

      // Deterministic repetition check (report-only): hedging/padding
      // shingles repeated 3+ times and links cited 4+ times — the
      // auto-citation and repeated-hedging tells an external review
      // caught on a real draft (2026-10) that the banned-phrase list
      // structurally cannot (each occurrence sits in a different
      // sentence).
      const repetitionWarning = buildRepetitionWarning(checkRepetition(result.body));
      if (repetitionWarning) {
        this.logger.warn({ jobId }, repetitionWarning);
      }

      // Claim ledger (Phase 3, report-only): the bounded extraction pass
      // ran inside the LLM pipeline already; here we just log that it
      // captured N claims (M derived via the deterministic tools) so
      // operators can see the model actually used them. Deliberately NOT
      // a gate — Phase 4 adds the body-numbers-⊆-ledger consistency check.
      if (result.claimLedger && result.claimLedger.length > 0) {
        this.logger.info(
          {
            jobId,
            claims: result.claimLedger.length,
            derived: result.claimLedger.filter((c) => c.derived).length,
            primary: result.claimLedger.filter((c) => c.tier === 'primary').length,
          },
          'Claim ledger captured during drafting (report-only; Phase 4 will consistency-check body numbers against it)',
        );
      }

      // Structural tells (report-only): template skeletons no phrase list
      // can catch — rhetorical-pivot paragraph openers at density, closer
      // formulas on the final paragraph, boilerplate section headers,
      // and the same paragraph-opening prefix repeated across sections
      // (external review, 2026-10: "detect the structure, not the phrase").
      const structuralWarning = buildStructuralTellsWarning(checkStructuralTells(result.body));
      if (structuralWarning) {
        this.logger.warn({ jobId }, structuralWarning);
      }

      // Brief compliance (deterministic, report-only): the topic string
      // often carries the assignment brief — "Key facts (pre-verified, use
      // these)", "Constraints (must follow)", external-link targets,
      // "Pre-ship checks: FCxx (...)" annotations. Live drafts repeatedly
      // failed those (wrong preload date, missing download-code fact,
      // forbidden speculation) with no layer noticing. Diff the shipped
      // body against whatever checkable rules the brief contains. Briefs
      // without recognizable structure parse to zero rules and stay
      // silent. Report-only for the same burn-in reason as the
      // consistency check.
      const briefWarning = buildBriefComplianceWarning(
        checkBriefCompliance(result.body, parseBriefRules(topic), site),
      );
      if (briefWarning) {
        this.logger.warn({ jobId }, briefWarning);
      }

      // Technical accuracy gate (deterministic, enforced): the live
      // failure pattern (Windows 11 24H2 article, 2026-10) — headline
      // fact right, settings path wrong, no confirm step, "only Windows
      // Update" — slipped past the brief-compliance checker, which only
      // diffs dates/prices/quoted phrases. The model receives the gate
      // instruction in the system prompt, and the rewrite loop above
      // spends up to MAX_TECH_ACCURACY_REPAIRS revisions against the
      // deterministic hits. Re-computed here on the best attempt that
      // actually ships: hits that survived the budget complete with a
      // 'technical-accuracy-fail' hold below (same class as hallmark-fail:
      // the text may be salvageable by a human, but it must not ship
      // until cleared).
      const finalTechAccuracy = checkTechnicalAccuracy(result.body);
      // A failing result always renders a warning (rulesParsed > 0), so no
      // null-guard is needed on the hold branch.
      const techAccuracyWarning = finalTechAccuracy.rulesParsed > 0 && !finalTechAccuracy.passed
        ? `${buildTechnicalAccuracyWarning(finalTechAccuracy)} Carries a 'technical-accuracy-fail' hold; cannot ship until a human clears it.`
        : buildTechnicalAccuracyWarning(finalTechAccuracy);
      if (techAccuracyWarning) {
        this.logger.warn(
          { jobId, techAccuracyRepairs, absoluteLanguageHits: finalTechAccuracy.absoluteLanguageHits.length, howToGaps: finalTechAccuracy.howToGaps.length, missingPrerequisites: finalTechAccuracy.missingPrerequisites.length, timeDecayHits: finalTechAccuracy.timeDecayHits.length },
          techAccuracyWarning,
        );
      }

      // Mechanical consistency check (Phase 4, report-only): every
      // number/date/time in the shipped body must exist in the claim
      // ledger or the retrieved evidence; every 4+ word quote must be a
      // substring of a retrieved source; every link must be in the
      // retrieved set; lead/closing numbers must echo somewhere in the
      // body. Runs on the same best-attempt result and carried evidence
      // as the grounding/plagiarism checks. Deliberately NOT a gate and
      // NOT rewrite feedback: the numerals check especially needs a
      // false-positive burn-in against real drafts before it can be
      // allowed to block shipping.
      const consistency = checkConsistency(result.body, result.claimLedger, searchEvidence);
      const consistencyWarning = buildConsistencyWarning(consistency);      if (consistencyWarning) {
        this.logger.warn(
          {
            jobId,
            unledgeredNumerals: consistency.unledgeredNumerals,
            unverifiedQuotes: consistency.unverifiedQuotes,
            unretrievedLinks: consistency.unretrievedLinks,
            leadClosingDrift: consistency.leadClosingDrift,
          },
          consistencyWarning,
        );
      }

      // Layer-3 fact-check pass (report-only, best-effort): ONE bounded
      // call to the INDEPENDENT per-claim verifier — fresh context, with
      // the article body, the claim ledger, and the carried evidence all
      // inline in the prompt — diffs the draft's disputable claims against
      // its own research. Contradicted claims, internal contradictions,
      // and source misrepresentations are exactly the classes the
      // deterministic layers cannot reach. (The same verifier also fed
      // targeted rewrite feedback once, earlier in the loop, when
      // rewrites remained.) A failure here (provider error, unparseable
      // output) must NEVER fail the job: log and continue.
      let factCheckWarning: string | null = null;
      if (this.llm.verifyClaims) {
        try {
          const verification = await this.llm.verifyClaims(result.taggedBody ?? result.body, result.claimLedger ?? [], searchEvidence);
          addUsage(totalUsage, verification.usage);
          factCheckWarning = buildFactCheckWarning(verification);
          if (factCheckWarning) {
            this.logger.warn({ jobId }, factCheckWarning);
          }
        } catch (e) {
          this.logger.warn(
            { err: (e as Error).message, jobId },
            'Claim-verification pass failed; continuing without it (report-only, must not fail the draft)',
          );
        }
      }

      if ((verdict !== null && !verdict.passes) || voiceMatch.driftStatus === 'flagged') {
        if (!budgetStopWarning) {
          this.logger.warn(
            {
              writerSlug,
              overallScore: score.overallScore,
              failedCategories: verdict?.failedCategories ?? [],
              driftStatus: voiceMatch.driftStatus,
              plagiarismSpans: plagiarism.spans.length,
            },
            `Still failing (EQ threshold and/or voice drift) after ${rewriteCount} rewrites — completing with the best attempt, not silently pretending success`,
          );
        }
      }

      // Batch B4 leftover-hallmark + soft-mirror warnings (computed on the
      // best attempt that actually ships). Soft mirrors stay report-only.
      // Leftover HARD hallmark hits are no longer warning-only: the job
      // completes with a 'hallmark-fail' hold below — like research-collapse,
      // the text may be salvageable by a human, but it must not ship until
      // resolved.
      const finalHallmarks = findAiHallmarkHits(result.body);
      const hallmarkWarning =
        finalHallmarks.length > 0
          ? `AI hallmark phrase(s) remain after ${hallmarkRepairs} hallmark repair(s): ${finalHallmarks.length} hit(s) left ` +
            "(carries a 'hallmark-fail' hold; cannot ship until a human clears it): " +
            finalHallmarks
              .slice(0, 3)
              .map((h) => `"${h.span.slice(0, 80)}"`)
              .join('; ') +
            (finalHallmarks.length > 3 ? ` (+${finalHallmarks.length - 3} more)` : '')
          : null;
      if (hallmarkWarning) {
        this.logger.warn({ jobId, hits: finalHallmarks.length }, hallmarkWarning);
      }
      const softMirrorWarning = buildSoftMirrorWarning(findSoftMirrorHits(result.body));
      if (softMirrorWarning) {
        this.logger.warn({ jobId }, softMirrorWarning);
      }

      // Absence-claim leftovers (live: iOS 27.2 draft, 2026-11 — fabricated
      // negatives like "no confirmed release date" weeks after release).
      // Contradictions that survived the revision budget complete with an
      // 'absence-claim-fabrication' hold, same class as hallmark-fail: the
      // text may be salvageable by a human, but a draft whose body asserts
      // as absent the very facts its research reports must not ship.
      const absenceWarning =
        finalAbsenceContradictions.length > 0
          ? `ABSENCE CLAIMS CONTRADICTED BY THE EVIDENCE remain after ${rewriteCount} revision(s): ` +
            `${finalAbsenceContradictions.length} fabricated negative(s) left ` +
            "(carries an 'absence-claim-fabrication' hold; cannot ship until a human clears it): " +
            finalAbsenceContradictions
              .slice(0, 3)
              .map((c) => `"${c.claim.slice(0, 80)}"`)
              .join('; ') +
            (finalAbsenceContradictions.length > 3 ? ` (+${finalAbsenceContradictions.length - 3} more)` : '')
          : null;
      if (absenceWarning) {
        this.logger.warn({ jobId, contradictions: finalAbsenceContradictions.length }, absenceWarning);
      }

      // Ship-stopper holds (dashboard-filterable). Batch B4: 'plagiarism-fail'
      // is no longer set here — unresolved plagiarism throws the retryable
      // error above, so a COMPLETED job always passed the verbatim gate.
      // The value stays in the ship-blocking set (ship-blocking-holds.ts) so
      // legacy job records and manifests written before B4 still cannot
      // ship. research-collapse and fabricated-ledger-sources keep their
      // complete-with-hold behavior: the text may be salvageable by a human,
      // but nothing automatic should treat it as publishable. repair-failed
      // routes the same way. hallmark-fail joins that class: leftover
      // AI-hallmark hits after the repair budget blocked nothing pre-B4, and
      // review kept flagging shipped drafts whose bodies still carried
      // hallmark phrasing. technical-accuracy-fail joins that class for the
      // same reason: absolute language in procedure sentences and how-to
      // sections missing confirm/fallback steps survived the repair budget,
      // and a wrong settings path or a promised "only route" is exactly what
      // a human must re-verify before the draft ships.
      const holds = [
        researchCollapsed ? 'research-collapse' : null,
        fabricatedLedgerSources ? 'fabricated-ledger-sources' : null,
        repairFailed ? 'repair-failed' : null,
        finalHallmarks.length > 0 ? 'hallmark-fail' : null,
        finalTechAccuracy.rulesParsed > 0 && !finalTechAccuracy.passed
          ? 'technical-accuracy-fail'
          : null,
        finalAbsenceContradictions.length > 0 ? 'absence-claim-fabrication' : null,
      ].filter((h): h is string => h !== null);

      this.logger.info(
        {
          writerSlug,
          similarity: voiceMatch.similarity,
          driftStatus: voiceMatch.driftStatus,
          distanceSigma: voiceMatch.distanceSigma,
          overallScore: score.overallScore,
          rewriteCount,
          totalUsage,
        },
        'Draft pipeline complete',
      );

      this.jobs.update(jobId, {
        status: DraftJobStatus.COMPLETED,
        title: result.title,
        excerpt: result.excerpt,
        body: result.body,
        metadata: result.metadata,
        sources: [...accumulatedSources],
        warning: [warning, budgetStopWarning, groundingWarning, repetitionWarning, consistencyWarning, factCheckWarning, hallmarkWarning, softMirrorWarning, repairWarning, briefWarning, techAccuracyWarning, absenceWarning].filter(Boolean).join(' ') || null,
        holds,
        voiceMatch,
        voiceMatchHistory,
        score,
        scoreHistory,
        rewriteCount,
        plagiarism: { passed: plagiarism.passed, spans: plagiarism.spans.length },
        completedAt: new Date().toISOString(),
        usage: totalUsage,
        currentPhase: 'finalized',
        phaseDetail:
          rewriteCount === 0
            ? `first draft cleared the bar (overall=${score.overallScore.toFixed(1)}, drift=${voiceMatch.driftStatus})`
            : `completed in ${rewriteCount + 1} attempts (rewrites=${rewriteCount}, overall=${score.overallScore.toFixed(1)}, drift=${voiceMatch.driftStatus})`,
        phaseStartedAt: Date.now(),
      });
      this.jobs.appendLog(
        jobId,
        plagiarism.passed ? 'info' : 'warn',
        rewriteCount === 0
          ? `First draft cleared the bar (overall=${score.overallScore.toFixed(1)}, drift=${voiceMatch.driftStatus})`
          : `Completed in ${rewriteCount + 1} attempts (rewrites=${rewriteCount}, overall=${score.overallScore.toFixed(1)}, drift=${voiceMatch.driftStatus})`,
      );
      if (!plagiarism.passed) {
        this.jobs.appendLog(jobId, 'warn', `Plagiarism: ${plagiarism.spans.length} copied passage(s) still overlap the retrieved evidence — review before publishing`);
      }
      if (holds.length > 0) {
        this.jobs.appendLog(jobId, 'warn', `Ship-stopper flags set: ${holds.join(', ')}`);
      }
  }

  /**
   * Step-level restart (batch B2): runs one hard pipeline step (LLM draft,
   * EQ scoring, LLM revise), re-running it up to maxRestarts times after a
   * transient failure before letting the error escape to the job-level
   * never-fail loop. Fail-fast config errors (missing API key, unresolvable
   * persona, no site threshold) are never restarted — nothing a re-run can
   * fix. Each restart bumps the job's restartCount and is surfaced in
   * phaseDetail so the dashboard shows the pipeline recovering live.
   * Backoff: base EQ_STEP_RESTART_BASE_DELAY_MS (5s in production),
   * multiplier 4 per restart (5s, then 20s).
   */
  private async runStepWithRestart<T>(
    jobId: string,
    stepName: string,
    fn: () => Promise<T>,
    maxRestarts = 2,
  ): Promise<T> {
    const baseDelayMs = stepRestartBaseDelayMs();
    for (let restart = 0; ; restart++) {
      try {
        return await fn();
      } catch (e) {
        if (isFailFastPipelineError(e) || restart >= maxRestarts) throw e;
        const restartCount = (this.jobs.get(jobId)?.restartCount ?? 0) + 1;
        this.jobs.update(jobId, {
          restartCount,
          phaseDetail: `Restarting ${stepName} (attempt ${restart + 2}) after: ${(e as Error).message.slice(0, 200)}`,
          phaseStartedAt: Date.now(),
        });
        this.jobs.appendLog(jobId, 'warn', `Step "${stepName}" failed (${(e as Error).message.slice(0, 160)}) — restarting it (attempt ${restart + 2})`);
        this.logger.warn(
          { err: (e as Error).message, jobId, stepName, restart: restart + 1, maxRestarts },
          'Pipeline step failed; restarting the step (never-fail batch B2)',
        );
        await sleep(baseDelayMs * 4 ** restart);
      }
    }
  }

  /**
   * Absence-claim sweep: extract sentences that assert absence/ignorance as
   * fact from the body IN CODE, then one bounded judge call checks each
   * against the retrieved evidence. Best-effort by contract (like the
   * claim-verification passes): no `completeText` implementation, zero
   * nominated claims, or a judge failure all yield [] — the pipeline must
   * never fail because the audit layer hiccuped.
   */
  private async sweepAbsenceClaims(
    jobId: string,
    body: string,
    evidence: ReadonlyArray<{ url: string; content: string }>,
    totalUsage: TokenUsage,
  ): Promise<AbsenceContradiction[]> {
    if (!this.llm.completeText) return [];
    try {
      const claims = findAbsenceClaims(body);
      if (claims.length === 0) return [];
      this.jobs.appendLog(
        jobId,
        'info',
        `Found ${claims.length} absence claim(s) — checking them against the evidence`,
      );
      const prompt = buildAbsenceContradictionPrompt(claims, evidence);
      const reply = await this.llm.completeText(prompt);
      addUsage(totalUsage, reply.usage);
      const contradictions = parseAbsenceContradictions(reply.text);
      if (contradictions.length > 0) {
        this.jobs.appendLog(
          jobId,
          'warn',
          `${contradictions.length} absence claim(s) contradicted by the evidence — revising`,
        );
      }
      return contradictions;
    } catch (e) {
      this.logger.warn(
        { err: (e as Error).message, jobId },
        'Absence-claim sweep failed; continuing without it (best-effort)',
      );
      return [];
    }
  }

  /**
   * Regression-log entry for a FAILED pipeline attempt that is about to be
   * retried at job level (batch B3) — one JSONL line per failed attempt so
   * fleet-level analysis sees restart pressure, not just terminal outcomes.
   * Best-effort like the terminal log: a write failure must never affect
   * the job.
   */
  private async logAttemptRegressionBestEffort(
    jobId: string,
    writerSlug: string,
    site: string,
    topic: string,
    totalUsage: { inputTokens: number; outputTokens: number },
    attempt: number,
    e: unknown,
  ): Promise<void> {
    try {
      await appendRegressionEntry({
        jobId,
        status: DraftJobStatus.FAILED,
        site,
        writerSlug,
        topic: topic.slice(0, 120),
        completedAt: new Date().toISOString(),
        eqScore: null,
        rewriteCount: 0,
        voiceDrift: null,
        plagiarismPassed: null,
        plagiarismSpans: null,
        warningClasses: ['pipeline-restart'],
        holds: [],
        sourceCount: 0,
        usage: { ...totalUsage },
      });
      this.logger.debug({ jobId, attempt, err: (e as Error).message }, 'pipeline-restart regression entry appended');
    } catch (err) {
      this.logger.warn(
        { err: (err as Error).message, jobId, attempt },
        'Failed to log a pipeline-restart regression entry; continuing without it',
      );
    }
  }

  /**
   * Ship manifest (ship-manifest.ts) — the operator's per-article review
   * artifact + re-ship source. A manifest write failure must NEVER fail the
   * job: the draft itself is the source of truth, the manifest is a
   * convenience artifact. Log and continue.
   */
  private async writeShipManifestBestEffort(jobId: string): Promise<void> {
    try {
      const job = this.jobs.get(jobId);
      if (!job) return;
      const path = await writeShipManifest(job);
      this.logger.info({ jobId }, `ship manifest written: ${path}`);
    } catch (e) {
      this.logger.warn(
        { err: (e as Error).message, jobId },
        'Failed to write ship manifest; continuing without it (the draft job itself is unaffected)',
      );
    }
  }

  /**
   * Cross-job regression log (regression-log.ts) — one reduced JSONL line
   * per terminal job, for fleet-level "are drafts getting cleaner"
   * analysis. Same best-effort contract as the manifest: a failure here
   * must never fail or alter the job.
   */
  private async logRegressionBestEffort(jobId: string): Promise<void> {
    try {
      const job = this.jobs.get(jobId);
      if (!job) return;
      const path = await appendRegressionEntry(buildRegressionEntry(job));
      if (path) this.logger.debug({ jobId }, `regression log appended: ${path}`);
    } catch (e) {
      this.logger.warn(
        { err: (e as Error).message, jobId },
        'Failed to append regression log; continuing without it (the draft job itself is unaffected)',
      );
    }
  }
}
