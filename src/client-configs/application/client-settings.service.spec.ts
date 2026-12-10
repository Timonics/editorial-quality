import { encryptSecret } from '../../common/crypto/secret-box';
import { ClientSettings } from './client-settings.service';
import type { StoredClientConfig } from '../domain/client-config.types';
import { currentClientContext } from '../domain/client-context';

const KEY = 'settings-test-key-settings-test-key!';
const T1 = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const row = (over: Partial<StoredClientConfig> = {}): StoredClientConfig => ({
  clientKey: 'initech', tenantId: T1, blogUuid: B1, domain: 'vt.example',
  llmProvider: null, llmModel: null, llmBaseUrl: null, llmApiKeyEncrypted: null,
  cerberusAppId: null, cerberusAppSecretEncrypted: null,
  createdBy: null, createdAt: new Date(), updatedAt: new Date(), ...over,
});

function setup(stored: StoredClientConfig | null, over: { secretsKey?: string; databaseUrl?: string } = {}) {
  const store = { get: jest.fn(() => Promise.resolve(stored)) };
  const config = { secretsKey: 'secretsKey' in over ? over.secretsKey : KEY, databaseUrl: 'databaseUrl' in over ? over.databaseUrl : 'postgresql://x' };
  return { settings: new ClientSettings(store as never, config as never), store };
}

describe('ClientSettings.resolveLlm', () => {
  it('returns null when the client has no LLM config', async () => {
    expect(await setup(row()).settings.resolveLlm('initech')).toBeNull();
  });

  it('returns null for an unknown client', async () => {
    expect(await setup(null).settings.resolveLlm('ghost')).toBeNull();
  });

  it('returns null without a database (CLI/dashboard modes)', async () => {
    expect(await setup(row(), { databaseUrl: undefined }).settings.resolveLlm('initech')).toBeNull();
  });

  it('decrypts the api key', async () => {
    const stored = row({ llmProvider: 'anthropic', llmModel: 'claude-opus-4-1', llmApiKeyEncrypted: encryptSecret('sk-vt', KEY) });
    expect(await setup(stored).settings.resolveLlm('initech')).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-4-1',
      baseUrl: null,
      apiKey: 'sk-vt',
      source: 'DB',
    });
  });

  it('treats an undecryptable key as unset instead of failing', async () => {
    const stored = row({ llmModel: 'claude-opus-4-1', llmApiKeyEncrypted: encryptSecret('sk-vt', 'another-key-another-key-another!!') });
    const resolved = await setup(stored).settings.resolveLlm('initech');
    expect(resolved).toMatchObject({ model: 'claude-opus-4-1', apiKey: null });
  });

  it('caches the resolution and re-reads after invalidate', async () => {
    const { settings, store } = setup(row({ llmModel: 'm1' }));
    await settings.resolveLlm('initech');
    await settings.resolveLlm('initech');
    expect(store.get).toHaveBeenCalledTimes(1);
    settings.invalidate('initech');
    await settings.resolveLlm('initech');
    expect(store.get).toHaveBeenCalledTimes(2);
  });
});

describe('ClientSettings.resolveCerberusApp', () => {
  it('returns null when the client has no Cerberus app', async () => {
    expect(await setup(row()).settings.resolveCerberusApp('initech')).toBeNull();
  });

  it('decrypts the app secret', async () => {
    const stored = row({ cerberusAppId: 'app_1', cerberusAppSecretEncrypted: encryptSecret('shh', KEY) });
    expect(await setup(stored).settings.resolveCerberusApp('initech')).toEqual({ appId: 'app_1', appSecret: 'shh', source: 'DB' });
  });

  it('treats an unreadable secret as unset instead of failing', async () => {
    const stored = row({ cerberusAppId: 'app_1', cerberusAppSecretEncrypted: 'not-valid' });
    expect(await setup(stored).settings.resolveCerberusApp('initech')).toEqual({ appId: 'app_1', appSecret: null, source: 'DB' });
  });
});

describe('ClientSettings.runAs', () => {
  it('runs inside the client context with its Cerberus app and blog', async () => {
    const stored = row({ cerberusAppId: 'app_1', cerberusAppSecretEncrypted: encryptSecret('shh', KEY) });
    const seen = await setup(stored).settings.runAs('initech', () => Promise.resolve(currentClientContext()));
    expect(seen).toEqual({ clientKey: 'initech', blogUuid: B1, cerberusApp: { appId: 'app_1', appSecret: 'shh', source: 'DB' } });
  });

  it('runs with no context for an unknown client', async () => {
    const seen = await setup(null).settings.runAs('ghost', () => Promise.resolve(currentClientContext()));
    expect(seen).toBeUndefined();
  });

  it('runs with no context when no clientKey is given', async () => {
    const seen = await setup(row()).settings.runAs(undefined, () => Promise.resolve(currentClientContext()));
    expect(seen).toBeUndefined();
  });

  it('does not leak the context outside the call', async () => {
    const { settings } = setup(row());
    await settings.runAs('initech', () => Promise.resolve());
    expect(currentClientContext()).toBeUndefined();
  });
});
