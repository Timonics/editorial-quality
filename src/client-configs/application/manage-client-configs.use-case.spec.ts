import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { decryptSecret } from '../../common/crypto/secret-box';
import { ClientBlogTakenError, ClientConfigExistsError, type StoredClientConfig } from '../domain/client-config.types';
import { ManageClientConfigsUseCase } from './manage-client-configs.use-case';

const T1 = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const SECRETS_KEY = 'test-secrets-key-test-secrets-key!';
const row = (over: Partial<StoredClientConfig> = {}): StoredClientConfig => ({
  clientKey: 'globex', tenantId: T1, blogUuid: B1, domain: 'globex.example',
  llmProvider: null, llmModel: null, llmBaseUrl: null, llmApiKeyEncrypted: null,
  cerberusAppId: null, cerberusAppSecretEncrypted: null,
  createdBy: 'user-1', createdAt: new Date(), updatedAt: new Date(), ...over,
});

function setup(over: { create?: jest.Mock; update?: jest.Mock; delete?: jest.Mock; find?: jest.Mock; secretsKey?: string } = {}) {
  const store = {
    create: over.create ?? jest.fn((input: object) => Promise.resolve(row(input as Partial<StoredClientConfig>))),
    update: over.update ?? jest.fn(() => Promise.resolve(row())),
    delete: over.delete ?? jest.fn(() => Promise.resolve(true)),
  };
  const registry = { find: over.find ?? jest.fn(() => Promise.resolve(row())), list: jest.fn(() => Promise.resolve([])) };
  const settings = { invalidate: jest.fn() };
  const config = {
    secretsKey: 'secretsKey' in over ? over.secretsKey : SECRETS_KEY,
  };
  return {
    useCase: new ManageClientConfigsUseCase(store as never, registry as never, settings as never, config as never),
    store,
    settings,
  };
}

const NEW = { find: jest.fn(() => Promise.resolve(null)) }; // a client that does not exist yet
const create = (over: Parameters<typeof setup>[0] = {}) => setup({ ...NEW, ...over });
const identity = { tenantId: T1, blogUuid: B1, domain: 'globex.example' };

describe('ManageClientConfigsUseCase.set (creating a new client)', () => {
  it('creates the client with the caller as creator', async () => {
    const { useCase, store } = create();
    const result = await useCase.set('globex', identity, 'user-1');
    expect(store.create).toHaveBeenCalledWith({ clientKey: 'globex', ...identity, createdBy: 'user-1' });
    expect(store.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({ clientKey: 'globex' });
  });

  it('creates the client WITH its settings in a single insert', async () => {
    const { useCase, store } = create();
    await useCase.set('globex', { ...identity, llm: { model: 'm' }, cerberusApp: { appId: 'app_1', appSecret: 'shh' } }, 'u');
    expect(store.create).toHaveBeenCalledTimes(1);
    const [arg] = (store.create as jest.Mock).mock.calls[0] as [Record<string, unknown>];
    expect(arg).toMatchObject({ clientKey: 'globex', llmModel: 'm', cerberusAppId: 'app_1', createdBy: 'u' });
    expect(decryptSecret(arg.cerberusAppSecretEncrypted as string, SECRETS_KEY)).toBe('shh');
  });

  it('normalises the domain and trims inputs', async () => {
    const { useCase, store } = create();
    await useCase.set(' globex ', { ...identity, domain: ' Globex.Example ', tenantId: ` ${T1} ` }, 'u');
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ clientKey: 'globex', domain: 'globex.example', tenantId: T1 }));
  });

  it.each(['Craft Factory', 'UPPER', '-leading', 'a'.repeat(64), 'dots.in.key'])('rejects the key %j', async (clientKey) => {
    await expect(create().useCase.set(clientKey, identity, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([['tenantId', 'not-a-uuid'], ['blogUuid', '12345'], ['domain', 'not a host'], ['domain', 'https://x.test']])('rejects a bad %s: %j', async (field, value) => {
    await expect(create().useCase.set('globex', { ...identity, [field]: value }, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['tenantId', 'blogUuid', 'domain'] as const)('is "not configured" (no create) when %s is missing: a mistyped key must not create a client', async (field) => {
    const { useCase, store } = create();
    const input = { ...identity, [field]: undefined };
    await expect(useCase.set('craft-factory', input, 'u')).rejects.toThrow(/not configured/);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('reports a duplicate key (a race) as a conflict', async () => {
    const { useCase } = create({ create: jest.fn(() => Promise.reject(new ClientConfigExistsError('globex'))) });
    await expect(useCase.set('globex', identity, 'u')).rejects.toBeInstanceOf(ConflictException);
  });

  it('reports a blog already bound to another client as a conflict (the typo guard)', async () => {
    const { useCase } = create({ create: jest.fn(() => Promise.reject(new ClientBlogTakenError())) });
    await expect(useCase.set('craft-factory', identity, 'u')).rejects.toBeInstanceOf(ConflictException);
  });

  it('validates settings before inserting anything', async () => {
    const { useCase, store } = create();
    await expect(useCase.set('globex', { ...identity, llm: { provider: 'openai' } }, 'u')).rejects.toBeInstanceOf(BadRequestException);
    expect(store.create).not.toHaveBeenCalled();
  });
});

describe('ManageClientConfigsUseCase.set (identity)', () => {
  it('changes only what is passed', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { domain: 'New.Example' }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { domain: 'new.example' });
  });

  it('refuses a call with nothing to change', async () => {
    await expect(setup().useCase.set('globex', {}, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates the new values', async () => {
    await expect(setup().useCase.set('globex', { blogUuid: 'nope' }, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is not found for an unknown client', async () => {
    const { useCase } = setup({ update: jest.fn(() => Promise.resolve(null)) });
    await expect(useCase.set('ghost', { domain: 'a.example' }, 'u')).rejects.toThrow(/not configured/);
  });

  it('invalidates the settings cache after a change', async () => {
    const { useCase, settings } = setup();
    await useCase.set('globex', { domain: 'new.example' }, 'u');
    expect(settings.invalidate).toHaveBeenCalledWith('globex');
  });

  it('reports a blog already bound to another client as a conflict', async () => {
    const { useCase } = setup({ update: jest.fn(() => Promise.reject(new ClientBlogTakenError())) });
    await expect(useCase.set('globex', { blogUuid: B1 }, 'u')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ManageClientConfigsUseCase.set (llm)', () => {
  it('encrypts the api key and patches the row', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: { provider: 'anthropic', model: 'claude-sonnet-4-5', baseUrl: 'https://api.anthropic.com/', apiKey: 'sk-secret' } }, 'u');
    const [, patch] = (store.update as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
    expect(patch.llmProvider).toBe('anthropic');
    expect(patch.llmModel).toBe('claude-sonnet-4-5');
    expect(patch.llmBaseUrl).toBe('https://api.anthropic.com');
    expect(decryptSecret(patch.llmApiKeyEncrypted as string, SECRETS_KEY)).toBe('sk-secret');
  });

  it('stores only the fields that were passed', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: { model: 'claude-opus-4-1' } }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { llmModel: 'claude-opus-4-1' });
  });

  it('clears a field when null is passed', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: { apiKey: null } }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { llmApiKeyEncrypted: null });
  });

  it('clears the whole block when llm is null', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: null }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', {
      llmProvider: null, llmModel: null, llmBaseUrl: null, llmApiKeyEncrypted: null,
    });
  });

  it('rejects an unsupported provider', async () => {
    await expect(setup().useCase.set('globex', { llm: { provider: 'openai' } }, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a non-http baseUrl', async () => {
    await expect(setup().useCase.set('globex', { llm: { baseUrl: 'ftp://x' } }, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses an empty llm block', async () => {
    await expect(setup().useCase.set('globex', { llm: {} }, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires EQCE_SECRETS_KEY to store an api key', async () => {
    await expect(setup({ secretsKey: undefined }).useCase.set('globex', { llm: { apiKey: 'sk-secret' } }, 'u'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rejects a plain-http baseUrl outside loopback (SSRF/key-exfiltration guard)', async () => {
    await expect(setup().useCase.set('globex', { llm: { baseUrl: 'http://attacker.example' } }, 'u'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows http on localhost for dev endpoints', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: { baseUrl: 'http://localhost:8080/' } }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { llmBaseUrl: 'http://localhost:8080' });
  });

  it('pins the provider default baseUrl when an apiKey is stored with no baseUrl', async () => {
    const { useCase, store } = setup({ find: jest.fn(() => Promise.resolve(row())) });
    await useCase.set('globex', { llm: { apiKey: 'sk-secret' } }, 'u');
    const [, patch] = (store.update as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
    expect(patch.llmBaseUrl).toBe('https://api.anthropic.com');
    expect(decryptSecret(patch.llmApiKeyEncrypted as string, SECRETS_KEY)).toBe('sk-secret');
  });

  it('clears the stored apiKey when baseUrl changes without re-supplying the key', async () => {
    const find = jest.fn(() => Promise.resolve(row({ llmBaseUrl: 'https://old.example', llmApiKeyEncrypted: 'enc' })));
    const { useCase, store } = setup({ find });
    await useCase.set('globex', { llm: { baseUrl: 'https://new.example' } }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { llmBaseUrl: 'https://new.example', llmApiKeyEncrypted: null });
  });

  it('keeps the stored apiKey when baseUrl and apiKey change in the same call', async () => {
    const find = jest.fn(() => Promise.resolve(row({ llmBaseUrl: 'https://old.example', llmApiKeyEncrypted: 'enc' })));
    const { useCase, store } = setup({ find });
    await useCase.set('globex', { llm: { baseUrl: 'https://new.example', apiKey: 'sk-secret' } }, 'u');
    const [, patch] = (store.update as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
    expect(patch.llmBaseUrl).toBe('https://new.example');
    expect(decryptSecret(patch.llmApiKeyEncrypted as string, SECRETS_KEY)).toBe('sk-secret');
  });
});

describe('ManageClientConfigsUseCase.set (cerberusApp app)', () => {
  it('stores the app id and encrypts the secret', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { cerberusApp: { appId: 'app_123', appSecret: 'shh' } }, 'u');
    const [, patch] = (store.update as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
    expect(patch.cerberusAppId).toBe('app_123');
    expect(decryptSecret(patch.cerberusAppSecretEncrypted as string, SECRETS_KEY)).toBe('shh');
  });

  it('requires EQCE_SECRETS_KEY to store the secret', async () => {
    await expect(setup({ secretsKey: undefined }).useCase.set('globex', { cerberusApp: { appSecret: 'shh' } }, 'u'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('clears the stored secret when the app id changes without re-supplying it', async () => {
    const find = jest.fn(() => Promise.resolve(row({ cerberusAppId: 'old', cerberusAppSecretEncrypted: 'enc' })));
    const { useCase, store } = setup({ find });
    await useCase.set('globex', { cerberusApp: { appId: 'new' } }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { cerberusAppId: 'new', cerberusAppSecretEncrypted: null });
  });

  it('keeps the secret when the app id and secret change together', async () => {
    const find = jest.fn(() => Promise.resolve(row({ cerberusAppId: 'old', cerberusAppSecretEncrypted: 'enc' })));
    const { useCase, store } = setup({ find });
    await useCase.set('globex', { cerberusApp: { appId: 'new', appSecret: 'shh' } }, 'u');
    const [, patch] = (store.update as jest.Mock).mock.calls[0] as [string, Record<string, unknown>];
    expect(patch.cerberusAppId).toBe('new');
    expect(decryptSecret(patch.cerberusAppSecretEncrypted as string, SECRETS_KEY)).toBe('shh');
  });

  it('clears the whole block when cerberusApp is null', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { cerberusApp: null }, 'u');
    expect(store.update).toHaveBeenCalledWith('globex', { cerberusAppId: null, cerberusAppSecretEncrypted: null });
  });
});

describe('ManageClientConfigsUseCase.set (several blocks)', () => {
  it('applies several blocks in ONE update call', async () => {
    const { useCase, store } = setup();
    await useCase.set('globex', { llm: { model: 'm' }, cerberusApp: { appId: 'a' } }, 'u');
    expect(store.update).toHaveBeenCalledTimes(1);
    expect(store.update).toHaveBeenCalledWith('globex', { llmModel: 'm', cerberusAppId: 'a' });
  });
});

describe('ManageClientConfigsUseCase.remove', () => {
  it('deletes a stored client', async () => {
    expect(await setup().useCase.remove('globex', 'u')).toBe(true);
  });

  it('is not found when nothing was stored under that key', async () => {
    const { useCase } = setup({ delete: jest.fn(() => Promise.resolve(false)) });
    await expect(useCase.remove('initech', 'u')).rejects.toBeInstanceOf(NotFoundException);
  });
});
