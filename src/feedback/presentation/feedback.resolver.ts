import { ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CurrentPrincipal } from '@timonics/auth-guard';
import type { Principal } from '../../auth/principal';
import { assertClientInTenant } from '../../client-configs/application/assert-client';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { SubmitEditorFeedbackUseCase } from '../application/use-cases/submit-editor-feedback.use-case';
import { GetWriterFeedbackSummaryUseCase } from '../application/use-cases/get-writer-feedback-summary.use-case';
import { EditorFeedbackType, SubmitEditorFeedbackInputType, WriterFeedbackSummaryType } from './graphql/editor-feedback.type';

/**
 * Editor feedback is kept per BLOG: a writer is an author on one blog, and a
 * blog belongs to exactly one client of one organization. Every call names a
 * client, which must be one of the caller's organization's (else "not
 * configured"), and its blog is the partition read or written.
 */
@Resolver()
export class FeedbackResolver {
  constructor(
    private readonly submit: SubmitEditorFeedbackUseCase,
    private readonly getSummary: GetWriterFeedbackSummaryUseCase,
    /** Lazy ClientRegistry lookup, so FeedbackModule needs no import edge to ClientConfigsModule. */
    private readonly moduleRef?: ModuleRef,
  ) {}

  private async tenantBlogId(principal: Principal, clientKey: string): Promise<string> {
    let registry: ClientRegistry | null;
    try {
      registry = this.moduleRef?.get(ClientRegistry, { strict: false }) ?? null;
    } catch {
      registry = null;
    }
    // Fail closed: without the registry no tenant check is possible.
    if (!registry) throw new ServiceUnavailableException('Client registry unavailable; cannot check tenancy');
    return (await assertClientInTenant(registry, principal.orgId, clientKey)).blogUuid;
  }

  @Mutation(() => EditorFeedbackType, {
    description:
      'Log one editor review of a shipped draft (P5 / EQ-CE-16) — the 7 structured categories plus the pass-the-voice ' +
      "verdict — for a writer on one of your organization's clients' blogs.",
  })
  async submitEditorFeedback(
    @Args('input') input: SubmitEditorFeedbackInputType,
    @CurrentPrincipal() principal: Principal,
  ): Promise<EditorFeedbackType> {
    const blogId = await this.tenantBlogId(principal, input.clientKey);
    return this.submit.execute({
      blogId,
      draftUuid: input.draftUuid,
      writerSlug: input.writerSlug,
      flaggedCategories: input.flaggedCategories,
      voiceVerdict: input.voiceVerdict,
      note: input.note,
      reviewer: input.reviewer ?? principal.subjectId,
    });
  }

  @Query(() => WriterFeedbackSummaryType, {
    description: "A writer's aggregated editor feedback on one of your clients' blogs — empty/zeroed if none exists yet.",
  })
  async writerFeedbackSummary(
    @Args('clientKey', { description: "The client (one of your organization's) whose blog the writer belongs to." }) clientKey: string,
    @Args('writerSlug') writerSlug: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WriterFeedbackSummaryType> {
    return this.getSummary.execute(await this.tenantBlogId(principal, clientKey), writerSlug);
  }
}
