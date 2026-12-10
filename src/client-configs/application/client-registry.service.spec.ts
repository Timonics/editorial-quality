import { ClientNotConfiguredError } from '../../config/domain/client-not-configured.error';
import type { StoredClientConfig } from '../domain/client-config.types';
import { ClientRegistry } from './client-registry.service';

const T1 = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const B2 = '33333333-3333-4333-8333-333333333333';

const stored = (clientKey: string, blogUuid: string, tenantId = T1): StoredClientConfig => ({
  clientKey, tenantId, blogUuid, domain: `${clientKey}.example`,
  llmProvider: null, llmModel: null, llmBaseUrl: null, llmApiKeyEncrypted: null,
  cerberusAppId: null, cerberusAppSecretEncrypted: null,
  createdBy: 'u1', createdAt: new Date(), updatedAt: new Date(),
});

function setup(rows: StoredClientConfig[], databaseUrl: string | null = 'postgres://x') {
  const store = {
    list: jest.fn(() => Promise.resolve(rows)),
    get: jest.fn((key: string) => Promise.resolve(rows.find((r) => r.clientKey === key) ?? null)),
    findByBlogUuid: jest.fn((blogUuid: string) => Promise.resolve(rows.find((r) => r.blogUuid === blogUuid) ?? null)),
    findByDomain: jest.fn((domain: string) => Promise.resolve(rows.find((r) => r.domain.toLowerCase() === domain.toLowerCase()) ?? null)),
  };
  return { registry: new ClientRegistry(store as never, { databaseUrl: databaseUrl ?? undefined } as never), store };
}

describe('ClientRegistry', () => {
  it('resolves a stored client', async () => {
    const { registry } = setup([stored('globex', B2)]);
    expect(await registry.resolve('globex')).toEqual({ clientId: 'globex', tenantId: T1, blogUuid: B2, domain: 'globex.example' });
  });

  it('lists the stored clients, sorted by key', async () => {
    const { registry } = setup([stored('initech', B1), stored('globex', B2)]);
    expect((await registry.list()).map((c) => c.clientKey)).toEqual(['globex', 'initech']);
  });

  it('throws for an unknown client', async () => {
    const { registry } = setup([]);
    await expect(registry.resolve('nope')).rejects.toBeInstanceOf(ClientNotConfiguredError);
    expect(await registry.has('nope')).toBe(false);
  });

  it('lists every client of a tenant (a tenant can have several blogs)', async () => {
    const { registry } = setup([stored('globex', B2), stored('initech', B1), stored('other', B1, '99999999-9999-4999-8999-999999999999')]);
    expect((await registry.forTenant(T1)).map((c) => c.clientKey)).toEqual(['globex', 'initech']);
  });

  it('finds clients by blog uuid and by domain (lowercased needle) at the store level', async () => {
    const { registry, store } = setup([stored('globex', B2)]);
    expect((await registry.findByBlogUuid(B2))?.clientKey).toBe('globex');
    expect(store.findByBlogUuid).toHaveBeenCalledWith(B2);
    expect((await registry.findByDomain('  Globex.EXAMPLE '))?.clientKey).toBe('globex');
    expect(store.findByDomain).toHaveBeenCalledWith('globex.example');
  });

  it('has no clients, and never touches the database, when there is no DATABASE_URL', async () => {
    const { registry, store } = setup([stored('globex', B2)], null);
    expect(await registry.list()).toEqual([]);
    expect(await registry.find('globex')).toBeNull();
    expect(await registry.findByBlogUuid(B2)).toBeNull();
    expect(await registry.findByDomain('globex.example')).toBeNull();
    expect(store.list).not.toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();
    expect(store.findByBlogUuid).not.toHaveBeenCalled();
    expect(store.findByDomain).not.toHaveBeenCalled();
  });
});
