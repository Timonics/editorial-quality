import { NotFoundException } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type { Principal } from '../../auth/principal';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import type { GetWriterFeedbackSummaryUseCase } from '../application/use-cases/get-writer-feedback-summary.use-case';
import type { SubmitEditorFeedbackUseCase } from '../application/use-cases/submit-editor-feedback.use-case';
import { FeedbackResolver } from './feedback.resolver';

const principal = (orgId: string): Principal => ({
  subjectId: 'user-1',
  orgId,
  role: 'MEMBER',
  scopes: [],
  tokenType: 'user',
  expiresAt: new Date(Date.now() + 60_000),
});
const clients = [
  { clientKey: 'acme', tenantId: 'org-a', blogUuid: 'blog-a' },
  { clientKey: 'globex', tenantId: 'org-b', blogUuid: 'blog-b' },
];

function setup() {
  const submit = { execute: jest.fn((input: object) => Promise.resolve({ id: 'f1', ...input })) };
  const summary = { execute: jest.fn(() => Promise.resolve({ totalSubmissions: 0 })) };
  const registry = { find: jest.fn((key: string) => Promise.resolve(clients.find((c) => c.clientKey === key) ?? null)) };
  const moduleRef = { get: jest.fn((token: unknown) => (token === ClientRegistry ? registry : null)) } as unknown as ModuleRef;
  const resolver = new FeedbackResolver(
    submit as unknown as SubmitEditorFeedbackUseCase,
    summary as unknown as GetWriterFeedbackSummaryUseCase,
    moduleRef,
  );
  return { resolver, submit, summary };
}

const input = (clientKey: string) => ({
  clientKey,
  draftUuid: 'article-1',
  writerSlug: 'jane-doe',
  flaggedCategories: ['tone'],
  voiceVerdict: 'pass',
});

describe('FeedbackResolver — per-blog, per-tenant', () => {
  it("writes feedback into the caller's own client's blog, attributed to the caller", async () => {
    const { resolver, submit } = setup();
    await resolver.submitEditorFeedback(input('acme'), principal('org-a'));
    expect(submit.execute).toHaveBeenCalledWith(expect.objectContaining({ blogId: 'blog-a', writerSlug: 'jane-doe', reviewer: 'user-1' }));
  });

  it("refuses another organization's client, writing and reading nothing", async () => {
    const { resolver, submit, summary } = setup();
    await expect(resolver.submitEditorFeedback(input('globex'), principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(resolver.writerFeedbackSummary('globex', 'jane-doe', principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    expect(submit.execute).not.toHaveBeenCalled();
    expect(summary.execute).not.toHaveBeenCalled();
  });

  it("reads the summary for the caller's own blog", async () => {
    const { resolver, summary } = setup();
    await resolver.writerFeedbackSummary('acme', 'jane-doe', principal('org-a'));
    expect(summary.execute).toHaveBeenCalledWith('blog-a', 'jane-doe');
  });
});
