import { NotFoundException } from '@nestjs/common';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { ClientSettings } from '../../client-configs/application/client-settings.service';
import { currentClientContext } from '../../client-configs/domain/client-context';
import type { Principal } from '../../auth/principal';
import { PersonaResolver } from './persona.resolver';

const T1 = 'tenant-1';

function setup() {
  const clients: Record<string, { clientKey: string; tenantId: string }> = {
    initech: { clientKey: 'initech', tenantId: T1 },
    other: { clientKey: 'other', tenantId: 'tenant-2' },
  };
  const registry = { find: jest.fn((key: string) => Promise.resolve(clients[key])) };
  // runAs just establishes the context the real ClientSettings would
  const settings = {
    runAs: jest.fn(async (clientKey: string, fn: () => Promise<unknown>) => {
      const { runInClientContext } = await import('../../client-configs/domain/client-context');
      return runInClientContext({ clientKey, blogUuid: 'blog', cerberusApp: null }, fn);
    }),
  };
  const moduleRef = { get: jest.fn((token: unknown) => (token === ClientRegistry ? registry : token === ClientSettings ? settings : null)) };
  const seen: Array<string | undefined> = [];
  const useCase = {
    execute: jest.fn(() => {
      seen.push(currentClientContext()?.clientKey);
      return Promise.resolve({ ok: true });
    }),
  };
  return { resolver: new PersonaResolver(useCase as never, moduleRef as never), useCase, seen };
}

const as = (orgId: string): Principal => ({
  subjectId: 'user-1',
  orgId,
  role: 'MEMBER',
  scopes: [],
  tokenType: 'user',
  expiresAt: new Date(Date.now() + 60_000),
});

describe('PersonaResolver.writerPersona', () => {
  it('runs the persona computation inside the client\'s own context', async () => {
    const { resolver, useCase, seen } = setup();
    await resolver.writerPersona('initech', 'jane-doe', as(T1));
    expect(useCase.execute).toHaveBeenCalledWith('jane-doe');
    expect(seen).toEqual(['initech']);
  });

  it('treats another tenant\'s client as not configured', async () => {
    const { resolver, useCase } = setup();
    await expect(resolver.writerPersona('other', 'jane-doe', as(T1))).rejects.toBeInstanceOf(NotFoundException);
    expect(useCase.execute).not.toHaveBeenCalled();
  });

  it('rejects an unknown client', async () => {
    const { resolver, useCase } = setup();
    await expect(resolver.writerPersona('ghost', 'jane-doe', as(T1))).rejects.toThrow('Client "ghost" is not configured');
    expect(useCase.execute).not.toHaveBeenCalled();
  });
});
