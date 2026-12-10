import { DependencyHealthService } from './dependency-health.service';

interface Cfg {
  databaseUrl?: string;
  searxng: { baseUrl?: string };
  calliope: { baseUrl?: string };
  cerberus: { jwksUrl?: string };
}

const none: Cfg = { searxng: {}, calliope: {}, cerberus: {} };

function setup(cfg: Partial<Cfg> = {}, queryRaw: () => Promise<unknown> = () => Promise.resolve([{ '?column?': 1 }])) {
  const prisma = { $queryRaw: jest.fn(queryRaw) };
  const service = new DependencyHealthService({ ...none, ...cfg } as never, prisma as never);
  return { service, prisma };
}

const byName = (results: Array<{ name: string; status: string }>, name: string): string | undefined =>
  results.find((r) => r.name === name)?.status;

describe('DependencyHealthService', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn(() => Promise.resolve(new Response('ok', { status: 200 })));
    global.fetch = fetchMock as never;
  });

  it('reports every dependency as NotConfigured when nothing is set, without calling anything', async () => {
    const { service, prisma } = setup();
    const results = await service.runAll();
    expect(results.map((r) => r.name)).toEqual(['database', 'searxng', 'calliope', 'cerberus']);
    expect(results.every((r) => r.status === 'NotConfigured')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('probes SearXNG at /healthz and Calliope at /v1/health, whatever the base URL ends with', async () => {
    const { service } = setup({ searxng: { baseUrl: 'http://searxng:8080/' }, calliope: { baseUrl: 'http://calliope:3002' } });
    await service.runAll();
    expect((fetchMock.mock.calls as string[][]).map((c) => c[0])).toEqual(['http://searxng:8080/healthz', 'http://calliope:3002/v1/health']);
  });

  it('counts any answer below 500 as reachable (a GraphQL endpoint answers a bare GET with a 4xx)', async () => {
    fetchMock.mockResolvedValue(new Response('bad request', { status: 400 }));
    const { service } = setup({ cerberus: { jwksUrl: 'http://cerberus/.well-known/jwks.json' } });
    expect(byName(await service.runAll(), 'cerberus')).toBe('Healthy');
  });

  it('marks a 5xx, a refused connection and a timeout as Unhealthy', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('boom', { status: 503 }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    const make = (): DependencyHealthService => setup({ searxng: { baseUrl: 'http://s' } }).service;
    for (let i = 0; i < 3; i++) {
      expect(byName(await make().runAll(), 'searxng')).toBe('Unhealthy');
    }
  });

  it('checks the database with a trivial query, and reports it down when that fails', async () => {
    expect(byName(await setup({ databaseUrl: 'postgresql://x' }).service.runAll(), 'database')).toBe('Healthy');
    const down = setup({ databaseUrl: 'postgresql://x' }, () => Promise.reject(new Error('connection refused')));
    expect(byName(await down.service.runAll(), 'database')).toBe('Unhealthy');
  });

  it('caches the sweep briefly and shares one in-flight sweep between concurrent callers', async () => {
    const { service } = setup({ searxng: { baseUrl: 'http://searxng:8080' } });
    const [first, second, third] = await Promise.all([service.runAll(), service.runAll(), service.runAll()]);
    // Three concurrent calls, one sweep: every probe fired exactly once.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(third).toBe(first);
    // A call right after reuses the cached result instead of re-probing.
    await service.runAll();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never puts a URL or an error message in the result (it is served without auth)', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED http://secret-host:8000'));
    const { service } = setup({ searxng: { baseUrl: 'http://secret-host:8000' }, databaseUrl: 'postgresql://user:pw@db/x' }, () =>
      Promise.reject(new Error('password authentication failed for user "user"')),
    );
    const text = JSON.stringify(await service.runAll());
    expect(text).not.toContain('secret-host');
    expect(text).not.toContain('password');
    expect(Object.keys((await service.runAll())[0]).sort()).toEqual(['name', 'responseTimeMs', 'status']);
  });
});
