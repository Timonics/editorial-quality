import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { ModuleRef } from '@nestjs/core';
import { CurrentPrincipal } from '@timonics/auth-guard';
import type { Principal } from '../../auth/principal';
import { assertBlogInTenant } from '../../client-configs/application/assert-client';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { DraftArticleUseCase } from '../application/use-cases/draft-article.use-case';
import {
  DraftJobStatus,
  DraftJobType,
  EditorGuidanceInputType,
} from './graphql/draft-job.type';
import { FEEDBACK_CATEGORIES, isFeedbackCategory } from '../../feedback/domain/editor-feedback';
import { normalizeSecondaryQueries } from '../../seo/domain/serp-landscape';
import type { EditorGuidance } from '../../scoring/domain/rewrite-feedback';

@Resolver(() => DraftJobType)
export class DraftingResolver {
  constructor(
    private readonly draftArticle: DraftArticleUseCase,
    /**
     * Lazy ClientRegistry lookup — not a constructor dependency, so the eq-ce
     * CLI can boot DraftingModule standalone without ClientConfigsModule.
     */
    private readonly moduleRef?: ModuleRef,
  ) {}

  private registry(): ClientRegistry {
    let registry: ClientRegistry | null;
    try {
      registry = this.moduleRef?.get(ClientRegistry, { strict: false }) ?? null;
    } catch {
      registry = null;
    }
    // Fail closed: without the registry no tenant check is possible.
    if (!registry) throw new ServiceUnavailableException('Client registry unavailable; cannot check tenancy');
    return registry;
  }

  /** The blogs of the caller's organization — the scope every draft-job read is limited to. */
  private async tenantBlogUuids(tenantId: string): Promise<Set<string>> {
    return new Set((await this.registry().forTenant(tenantId)).map((c) => c.blogUuid));
  }

  @Mutation(() => DraftJobType, {
    description:
      "Draft an article on `topic` for one of your organization's blogs, styled in `writerSlug`'s persona " +
      '(see the writerPersona query). Starts a job and returns immediately with status PENDING; poll ' +
      'draftStatus with the returned jobId.',
  })
  async startDraftArticle(
    @Args('writerSlug', { description: "The writer: a Calliope author id, or the author's name as a slug, e.g. \"jane-doe\"." }) writerSlug: string,
    @Args('site', { description: 'The site domain, e.g. "example.com" (its calibrated quality threshold and own host).' }) site: string,
    @Args('topic', { description: 'What the article should be about.' }) topic: string,
    @Args('maxBudgetUsd', {
      type: () => Number,
      nullable: true,
      description:
        'Optional cost cap in USD for this job\'s LLM calls, across the whole job. Gates further REWRITES ' +
        '(the first draft always happens) and bounds never-fail pipeline restarts: if cumulative spend meets ' +
        'the cap after a failed attempt, the job is FAILED with "spend cap reached after N attempts" rather ' +
        'than restarting. Omit (or 0) for no cap.',
    })
    maxBudgetUsd: number | undefined,
    @Args('editorGuidance', {
      type: () => EditorGuidanceInputType,
      nullable: true,
      description:
        'Optional editor-submitted feedback to apply during the rewrite-loop pass. ' +
        "Pairs with submitEditorFeedback (which records the audit trail) — " +
        "this is the action shape that flows from a review into the next " +
        'revise. When supplied, the EDITOR GUIDANCE section is appended to ' +
        'buildRewriteFeedback\'s output, with an explicit priority statement ' +
        "that the human review supersedes the auto-detector's heuristics.",
    })
    editorGuidance: EditorGuidanceInputType | undefined,
    @Args('blogUuid', {
      type: () => String,
      description:
        "The blog this draft is for — one of your organization's clients' blogs. The writer persona is read " +
        'from it and the finished draft is published to it.',
    })
    blogUuid: string,
    @Args('targetQuery', {
      type: () => String,
      nullable: true,
      description:
        'Optional target search query this draft should rank for (Mechanism A). When set, the pipeline measures ' +
        'the live SERP for this query pre-draft (top-ranking pages, mechanically extracted subtopics/entities), ' +
        'injects that evidence into the drafting prompt, and scores the finished draft deterministically against ' +
        'the query and the measured SERP (query placement, subtopic coverage). Omit for a plain topic-driven draft.',
    })
    targetQuery: string | undefined,
    @Args('secondaryQueries', {
      type: () => [String],
      nullable: true,
      description:
        'Optional supporting keywords for the target query (Mechanism A2). Each is measured against its own live SERP ' +
        '(best-effort) and its consensus subtopics merged into the draft-targeting evidence; coverage of the list is scored as ' +
        'secondary_keyword_coverage. Normalized before use: trimmed, deduped, the primary query removed, capped at 5. ' +
        'Only meaningful alongside targetQuery — ignored otherwise.',
    })
    secondaryQueries: string[] | undefined,
    @CurrentPrincipal() principal: Principal,
  ): Promise<DraftJobType> {
    await assertBlogInTenant(this.registry(), principal.orgId, blogUuid);
    // Sentinel review (WARN): validate at the GraphQL boundary instead of
    // casting. These values are interpolated verbatim into the rewrite
    // prompt's EDITOR GUIDANCE section, so an unvalidated caller could
    // inject arbitrary text into the LLM loop. Only known feedback
    // categories and the pass/fail enum get through.
    let guidance: EditorGuidance | undefined;
    if (editorGuidance) {
      const unknown = editorGuidance.flaggedCategories.filter((c) => !isFeedbackCategory(c));
      if (unknown.length > 0) {
        throw new BadRequestException(
          `editorGuidance.flaggedCategories contains unknown categories: [${unknown.join(', ')}]. ` +
            `Valid categories: ${FEEDBACK_CATEGORIES.join(', ')}.`,
        );
      }
      if (editorGuidance.voiceVerdict !== 'pass' && editorGuidance.voiceVerdict !== 'fail') {
        throw new BadRequestException(
          `editorGuidance.voiceVerdict must be "pass" or "fail"; got "${editorGuidance.voiceVerdict}".`,
        );
      }
      guidance = {
        // Validated above — the type guard now narrows instead of casting.
        flaggedCategories: editorGuidance.flaggedCategories.filter(isFeedbackCategory),
        voiceVerdict: editorGuidance.voiceVerdict,
        note: editorGuidance.note,
      };
    }
    // Sentinel review (WARN): normalize the primary ONCE, at the boundary.
    // The use-case start/runAndWait re-normalizes defensively, but the echo
    // below and the secondary-keyword dedupe must agree on the same surface
    // — otherwise ' windows 10 esu ' would echo raw while secondaries were
    // deduped against a different form than the job record stores.
    const primaryQuery = targetQuery && targetQuery.trim().length > 0 ? targetQuery.trim() : undefined;
    const jobId = this.draftArticle.start(writerSlug, site, topic, maxBudgetUsd, guidance, blogUuid, primaryQuery, secondaryQueries);
    return {
      jobId,
      status: DraftJobStatus.PENDING,
      title: null,
      excerpt: null,
      body: null,
      metadata: null,
      errorMessage: null,
      sources: [],
      warning: null,
      voiceMatch: null,
      voiceMatchHistory: [],
      score: null,
      scoreHistory: [],
      rewriteCount: 0,
      restartCount: 0,
      usage: { inputTokens: 0, outputTokens: 0 },
      currentPhase: 'queued',
      phaseDetail: 'job enqueued; waiting for the runner to pick it up',
      phaseStartedAt: Date.now(),
      plagiarism: null,
      holds: [],
      // Mirror the store's default factory (draft-job.store.ts) so the
      // returned literal always carries the four "set by first transition"
      // fields, even when callers read them before the runner picks the
      // job up. Without these, downstream consumers that key off
      // job.writerSlug / site / topic / completedAt see `undefined`
      // instead of the documented `null` (Sentinel review).
      writerSlug: null,
      site: null,
      topic: null,
      completedAt: null,
      startedAt: Date.now(),
      blogUuid,
      // Echoes the (normalized) target search query (or null — a plain
      // topic-driven draft).
      targetQuery: primaryQuery ?? null,
      // Echoes the normalized supporting keywords (empty for single-keyword / plain drafts).
      secondaryQueries: primaryQuery ? normalizeSecondaryQueries(primaryQuery, secondaryQueries) : [],
      // Mirror of the store's initial "Job created" entry — the literal
      // must satisfy the non-nullable log field before the runner appends.
      log: [{ at: new Date().toISOString(), level: 'info', message: 'Job created — waiting for the pipeline to pick it up' }],
    };
  }

  @Query(() => DraftJobType, { description: 'Poll the status of a job started by startDraftArticle.' })
  async draftStatus(@Args('jobId') jobId: string, @CurrentPrincipal() principal: Principal): Promise<DraftJobType> {
    const job = this.draftArticle.status(jobId);
    // Another organization's job answers exactly like a missing one.
    if (!job || job.blogUuid === null || !(await this.tenantBlogUuids(principal.orgId)).has(job.blogUuid)) {
      throw new NotFoundException(`No draft job found with id "${jobId}".`);
    }
    return job;
  }

  @Query(() => [DraftJobType], {
    description:
      "List your organization's draft jobs (those started for one of its clients' blogs), newest first. " +
      'Optional filters: blogUuid (exact match), status, and limit (default 50). Jobs are held in this ' +
      "process's memory, so the listing covers the instance's lifetime only.",
  })
  async draftJobs(
    @CurrentPrincipal() principal: Principal,
    @Args('blogUuid', { type: () => String, nullable: true, description: "Only jobs for this blog (one of your organization's)." })
    blogUuid: string | undefined,
    @Args('status', { type: () => DraftJobStatus, nullable: true, description: 'Only jobs in this status. Omit for all statuses.' })
    status: DraftJobStatus | undefined,
    @Args('limit', { type: () => Int, nullable: true, description: 'Max jobs to return (default 50).' })
    limit: number | undefined,
  ): Promise<DraftJobType[]> {
    const allowed = await this.tenantBlogUuids(principal.orgId);
    return this.draftArticle
      .listJobs({ blogUuid, status, limit })
      .filter((job) => job.blogUuid !== null && allowed.has(job.blogUuid));
  }
}
