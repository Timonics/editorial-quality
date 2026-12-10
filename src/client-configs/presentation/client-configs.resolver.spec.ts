import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { SCOPES_KEY } from '@timonics/auth-guard';
import { ADMIN_SCOPE, type Principal } from '../../auth/principal';
import { ClientConfigsResolver } from './client-configs.resolver';
import type { ManageClientConfigsUseCase } from '../application/manage-client-configs.use-case';
import type { ClientRegistry } from '../application/client-registry.service';
import type { ClientConfigRecord } from '../domain/client-config.types';

const T_A = '11111111-1111-4111-8111-111111111111';
const T_B = '99999999-9999-4999-8999-999999999999';

const record = (tenantId: string, clientKey = 'globex'): ClientConfigRecord => ({
  clientKey,
  tenantId,
  blogUuid: '22222222-2222-4222-8222-222222222222',
  domain: `${clientKey}.example`,
  llmProvider: null,
  llmModel: null,
  llmBaseUrl: null,
  llmApiKeyEncrypted: null,
  cerberusAppId: null,
  cerberusAppSecretEncrypted: null,
  createdBy: 'u1',
  createdAt: new Date(),
  updatedAt: new Date(),
});

const principal = (orgId: string): Principal => ({
  subjectId: 'user-1',
  orgId,
  role: 'ADMIN',
  scopes: [ADMIN_SCOPE],
  tokenType: 'user',
  expiresAt: new Date(Date.now() + 60_000),
});

function setup(rows: ClientConfigRecord[]) {
  const manage = {
    set: jest.fn(() => Promise.resolve(rows[0])),
    remove: jest.fn(() => Promise.resolve(true)),
  };
  const registry = {
    find: jest.fn((key: string) => Promise.resolve(rows.find((r) => r.clientKey === key) ?? null)),
    forTenant: jest.fn((tenantId: string) => Promise.resolve(rows.filter((r) => r.tenantId === tenantId))),
  };
  const resolver = new ClientConfigsResolver(
    manage as unknown as ManageClientConfigsUseCase,
    registry as unknown as ClientRegistry,
  );
  return { resolver, manage, registry };
}

describe('ClientConfigsResolver tenant isolation', () => {
  it('lists only the caller organization\'s clients', async () => {
    const { resolver } = setup([record(T_A, 'initech'), record(T_B, 'globex')]);
    const own = await resolver.clientConfigs(principal(T_A));
    expect(own.map((c) => c.clientKey)).toEqual(['initech']);
  });

  it("answers another organization's client as not configured (no existence leak)", async () => {
    const { resolver } = setup([record(T_B)]);
    await expect(resolver.clientConfig('globex', principal(T_A))).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses to change another organization's client, with no write", async () => {
    const { resolver, manage } = setup([record(T_B)]);
    await expect(
      resolver.setClientConfig('globex', undefined, undefined, { model: 'm' }, undefined, principal(T_A)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(manage.set).not.toHaveBeenCalled();
  });

  it("refuses to delete another organization's client", async () => {
    const { resolver, manage } = setup([record(T_B)]);
    await expect(resolver.deleteClientConfig('globex', principal(T_A))).rejects.toBeInstanceOf(NotFoundException);
    expect(manage.remove).not.toHaveBeenCalled();
  });

  it('creates a new client in the caller organization, never one named by an argument', async () => {
    const { resolver, manage } = setup([]);
    await resolver.setClientConfig('newclient', 'b1', 'new.example', undefined, undefined, principal(T_A));
    expect(manage.set).toHaveBeenCalledWith(
      'newclient',
      { tenantId: T_A, blogUuid: 'b1', domain: 'new.example' },
      'user-1',
    );
  });

  it('never moves an existing client to another organization', async () => {
    const { resolver, manage } = setup([record(T_A)]);
    await resolver.setClientConfig('globex', undefined, 'renamed.example', undefined, undefined, principal(T_A));
    expect(manage.set).toHaveBeenCalledWith('globex', { domain: 'renamed.example' }, 'user-1');
  });

  it('passes only the blocks that were sent, and null clears a block', async () => {
    const { resolver, manage } = setup([record(T_A)]);
    await resolver.setClientConfig('globex', undefined, undefined, null, { appId: 'app_1', appSecret: 's' }, principal(T_A));
    expect(manage.set).toHaveBeenCalledWith(
      'globex',
      { llm: null, cerberusApp: { appId: 'app_1', appSecret: 's' } },
      'user-1',
    );
  });
});

describe('ClientConfigsResolver write mutations need org:admin', () => {
  // ScopesGuard reads this metadata; pinning it here makes dropping the
  // requirement fail CI instead of silently letting any member write secrets.
  const proto = ClientConfigsResolver.prototype as unknown as Record<string, object>;
  it.each(['setClientConfig', 'deleteClientConfig'])('%s requires the org:admin scope', (method) => {
    expect(Reflect.getMetadata(SCOPES_KEY, proto[method])).toEqual([ADMIN_SCOPE]);
  });

  it.each(['clientConfigs', 'clientConfig'])('%s is open to any member of the organization', (method) => {
    expect(Reflect.getMetadata(SCOPES_KEY, proto[method])).toBeUndefined();
  });
});
