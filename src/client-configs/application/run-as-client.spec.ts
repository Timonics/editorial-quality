import { currentClientContext } from '../domain/client-context';
import { ClientRegistry } from './client-registry.service';
import { ClientSettings } from './client-settings.service';
import { runAsClient } from './run-as-client';

const settings = {
  runAs: jest.fn((key: string, fn: () => Promise<unknown>) => fn().then((v) => ({ key, v }))),
};
const registry = { findByBlogUuid: jest.fn((blog: string) => Promise.resolve(blog === 'blog-1' ? { clientKey: 'initech' } : null)) };
const moduleRef = {
  get: jest.fn((token: unknown) => (token === ClientSettings ? settings : token === ClientRegistry ? registry : null)),
};

beforeEach(() => jest.clearAllMocks());

describe('runAsClient', () => {
  it('just runs fn with no target', async () => {
    expect(await runAsClient(moduleRef as never, undefined, () => Promise.resolve('x'))).toBe('x');
    expect(settings.runAs).not.toHaveBeenCalled();
  });

  it('just runs fn with no ModuleRef (unit tests, CLI)', async () => {
    expect(await runAsClient(undefined, 'initech', () => Promise.resolve('x'))).toBe('x');
    expect(currentClientContext()).toBeUndefined();
  });

  it('runs inside the client when given a clientKey', async () => {
    expect(await runAsClient(moduleRef as never, 'initech', () => Promise.resolve('x'))).toEqual({ key: 'initech', v: 'x' });
  });

  it('derives the client from a blog uuid when no clientKey is given', async () => {
    const out = await runAsClient(moduleRef as never, { blogUuid: 'blog-1' }, () => Promise.resolve('x'));
    expect(out).toEqual({ key: 'initech', v: 'x' });
  });

  it('prefers an explicit clientKey over the blog lookup', async () => {
    await runAsClient(moduleRef as never, { clientKey: 'cf', blogUuid: 'blog-1' }, () => Promise.resolve('x'));
    expect(settings.runAs).toHaveBeenCalledWith('cf', expect.any(Function));
    expect(registry.findByBlogUuid).not.toHaveBeenCalled();
  });

  it('just runs fn for a blog that belongs to no client', async () => {
    expect(await runAsClient(moduleRef as never, { blogUuid: 'unknown' }, () => Promise.resolve('x'))).toBe('x');
    expect(settings.runAs).not.toHaveBeenCalled();
  });

  it('propagates a registry failure instead of silently running env-scoped', async () => {
    // A store/DB blip must fail the operation — swallowing it would run fn
    // outside the client context and mis-ship to the deployment-wide blog
    // (Sentinel review CRITICAL).
    const failing = {
      get: jest.fn((token: unknown) =>
        token === ClientSettings
          ? settings
          : { findByBlogUuid: jest.fn(() => Promise.reject(new Error('db blip'))) },
      ),
    };
    await expect(
      runAsClient(failing as never, { blogUuid: 'blog-1' }, () => Promise.resolve('x')),
    ).rejects.toThrow('db blip');
    expect(settings.runAs).not.toHaveBeenCalled();
  });

  it('just runs fn when the providers cannot be resolved', async () => {
    const broken = { get: jest.fn(() => { throw new Error('no provider'); }) };
    expect(await runAsClient(broken as never, 'initech', () => Promise.resolve('x'))).toBe('x');
  });
});
