import { runInClientContext } from '../client-configs/domain/client-context';
import type { AppConfigService } from '../config/app-config.service';
import { CalliopeClient } from './calliope.client';
import { ContentServiceError, ContentServiceNotConfiguredError } from './calliope.errors';
import { CerberusTokenClient } from './cerberus-token.client';

const TOKEN_URL = 'https://cerberus.example.com/v1/oauth/token';
const BASE = 'https://calliope.example.com';

function config(over: { defaultApp?: { appId?: string; appSecret?: string }; defaultBlogId?: string; tokenUrl?: string } = {}) {
  return {
    cerberus: {
      tokenUrl: 'tokenUrl' in over ? over.tokenUrl : TOKEN_URL,
      appScope: 'content:write',
      defaultApp: over.defaultApp ?? { appId: 'env-app', appSecret: 'env-secret' },
    },
    calliope: { baseUrl: BASE, timeoutMs: 5000, defaultBlogId: 'defaultBlogId' in over ? over.defaultBlogId : 'env-blog' },
  } as unknown as AppConfigService;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const tokenOk = (scope = 'content:write', token = 'tok-1') => json(200, { access_token: token, token_type: 'Bearer', expires_in: 900, scope });

describe('CerberusTokenClient', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as never;
  });

  it('mints with the client_credentials grant (form-encoded) and caches the token', async () => {
    fetchMock.mockResolvedValue(tokenOk());
    const client = new CerberusTokenClient(config());
    await expect(client.token({ appId: 'a1', appSecret: 's1' })).resolves.toBe('tok-1');
    await expect(client.token({ appId: 'a1', appSecret: 's1' })).resolves.toBe('tok-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TOKEN_URL);
    expect(init.headers).toMatchObject({ 'content-type': 'application/x-www-form-urlencoded' });
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'a1',
      client_secret: 's1',
      scope: 'content:write',
    });
  });

  it('names the fix when Cerberus does not grant content:write', async () => {
    fetchMock.mockResolvedValue(tokenOk('app:read'));
    await expect(new CerberusTokenClient(config()).token({ appId: 'a1', appSecret: 's1' })).rejects.toThrow(
      /was not granted content:write \(granted: app:read\)/,
    );
  });

  it('reports a refused grant without echoing the secret', async () => {
    fetchMock.mockResolvedValue(json(404, { code: 'app.not_found', message: 'nope' }));
    const error = await new CerberusTokenClient(config()).token({ appId: 'a1', appSecret: 'TOP-SECRET' }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(ContentServiceError);
    expect((error as Error).message).toContain('app.not_found');
    expect((error as Error).message).not.toContain('TOP-SECRET');
  });

  it('needs CERBERUS_TOKEN_URL', async () => {
    await expect(new CerberusTokenClient(config({ tokenUrl: undefined })).token({ appId: 'a', appSecret: 's' })).rejects.toBeInstanceOf(
      ContentServiceNotConfiguredError,
    );
  });
});

describe('CalliopeClient', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as never;
  });

  const build = (cfg = config()) => new CalliopeClient(cfg, new CerberusTokenClient(cfg));

  it('calls as the client context app, on the client blog', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(json(200, { id: 'art-1', title: 'T' }));
    const client = build();
    await runInClientContext({ clientKey: 'acme', blogUuid: 'acme-blog', cerberusApp: { appId: 'acme-app', appSecret: 'acme-secret' } }, () =>
      client.getArticle('art-1'),
    );
    const tokenBody = Object.fromEntries(new URLSearchParams((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string));
    expect(tokenBody.client_id).toBe('acme-app');
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`${BASE}/v1/blogs/acme-blog/articles/art-1`);
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok-1' });
  });

  it('falls back to the deployment app and CALLIOPE_BLOG_ID outside any client (the CLI)', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(json(200, { data: [], meta: { total: 0, page: 1, pageSize: 100 } }));
    await build().listTags();
    const tokenBody = Object.fromEntries(new URLSearchParams((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string));
    expect(tokenBody.client_id).toBe('env-app');
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(`${BASE}/v1/blogs/env-blog/tags?page=1&pageSize=100`);
  });

  it('says exactly what is missing', async () => {
    const client = build(config({ defaultApp: {}, defaultBlogId: undefined }));
    await expect(client.listTags()).rejects.toThrow(/missing: CALLIOPE_BLOG_ID, CERBERUS_APP_ID\/CERBERUS_APP_SECRET/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pages through a whole list', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenOk())
      .mockResolvedValueOnce(json(200, { data: Array.from({ length: 100 }, (_, i) => ({ id: `t${i}` })), meta: { total: 101, page: 1, pageSize: 100 } }))
      .mockResolvedValueOnce(json(200, { data: [{ id: 't100' }], meta: { total: 101, page: 2, pageSize: 100 } }));
    expect(await build().listTags()).toHaveLength(101);
  });

  it('re-mints once on a 401 (revoked or rotated app token)', async () => {
    fetchMock
      .mockResolvedValueOnce(tokenOk('content:write', 'old'))
      .mockResolvedValueOnce(json(401, { code: 'authorization.token.invalid', message: 'bad' }))
      .mockResolvedValueOnce(tokenOk('content:write', 'new'))
      .mockResolvedValueOnce(json(200, { id: 'a' }));
    await build().getArticle('a');
    expect(((fetchMock.mock.calls[3] as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBe('Bearer new');
  });

  it('answers null for a missing article, and surfaces calliope error codes otherwise', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(json(404, { code: 'article.not_found', message: 'no' }));
    const client = build();
    await expect(client.getArticle('nope')).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(json(400, { code: 'article.publish.incomplete', message: 'Cannot publish: coverImage' }));
    const error = await client.createArticle({ id: 'x', title: 't', content: [], authorId: 'a' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, code: 'article.publish.incomplete' });
  });
});
