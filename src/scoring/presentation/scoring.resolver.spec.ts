import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type { Principal } from '../../auth/principal';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { ScoringResolver } from './scoring.resolver';

/**
 * Site thresholds and calibration runs are keyed by site, not tenant, so the
 * resolver is what keeps one organization from reading or overwriting
 * another's: a site must resolve to one of the CALLER's clients.
 */
const principal = (orgId: string): Principal => ({
  subjectId: 'user-1',
  orgId,
  role: 'ADMIN',
  scopes: [],
  tokenType: 'user',
  expiresAt: new Date(Date.now() + 60_000),
});

const clients = [
  { clientKey: 'acme', tenantId: 'org-a', domain: 'acme.example', blogUuid: 'blog-a' },
  { clientKey: 'globex', tenantId: 'org-b', domain: 'globex.example', blogUuid: 'blog-b' },
];

function setup(withRegistry = true) {
  const registry = {
    forTenant: jest.fn((tenantId: string) => Promise.resolve(clients.filter((c) => c.tenantId === tenantId))),
    find: jest.fn((key: string) => Promise.resolve(clients.find((c) => c.clientKey === key) ?? null)),
  };
  const moduleRef = {
    get: jest.fn((token: unknown) => (withRegistry && token === ClientRegistry ? registry : null)),
  } as unknown as ModuleRef;
  const getThreshold = { execute: jest.fn(() => Promise.resolve({ site: 'x' })) };
  const runs = {
    create: jest.fn((site: string, clientKey: string | null) => ({ runId: 'run-1', site, clientKey })),
    get: jest.fn((runId: string) =>
      runId === 'run-a' ? { runId, clientKey: 'acme' } : runId === 'run-b' ? { runId, clientKey: 'globex' } : null,
    ),
    listRecent: jest.fn(() => [
      { runId: 'run-a', clientKey: 'acme' },
      { runId: 'run-b', clientKey: 'globex' },
      { runId: 'run-none', clientKey: null },
    ]),
    log: jest.fn(),
    fail: jest.fn(),
  };
  const calibrate = { execute: jest.fn(() => new Promise(() => undefined)) }; // never settles: background run
  const recalibrate = { execute: jest.fn((blogId: string, writerSlug: string) => Promise.resolve({ blogId, writerSlug })) };
  const resolver = new ScoringResolver(calibrate as never, getThreshold as never, recalibrate as never, runs as never, moduleRef);
  return { resolver, getThreshold, runs, calibrate, recalibrate };
}

describe('ScoringResolver tenancy', () => {
  it("reads the threshold of the caller's own site (exact domain or a host under it)", async () => {
    const { resolver, getThreshold } = setup();
    await resolver.siteThreshold('acme.example', principal('org-a'));
    await resolver.siteThreshold('acme.example.cdn-host.net', principal('org-a'));
    expect(getThreshold.execute).toHaveBeenCalledTimes(2);
  });

  it("refuses another organization's site, without reading it", async () => {
    const { resolver, getThreshold } = setup();
    await expect(resolver.siteThreshold('globex.example', principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    expect(getThreshold.execute).not.toHaveBeenCalled();
  });

  it("refuses to calibrate another organization's site or client", async () => {
    const { resolver, runs } = setup();
    await expect(resolver.startSiteThresholdCalibration('globex.example', principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      resolver.startSiteThresholdCalibration('acme.example', principal('org-a'), 'globex'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(runs.create).not.toHaveBeenCalled();
  });

  it("starts a calibration for the caller's site as its client", async () => {
    const { resolver, runs } = setup();
    await resolver.startSiteThresholdCalibration('acme.example', principal('org-a'));
    expect(runs.create).toHaveBeenCalledWith('acme.example', 'acme');
  });

  it("shows only the caller's calibration runs", async () => {
    const { resolver } = setup();
    expect(await resolver.thresholdCalibration('run-a', principal('org-a'))).toMatchObject({ runId: 'run-a' });
    expect(await resolver.thresholdCalibration('run-b', principal('org-a'))).toBeNull();
    const listed = await resolver.calibrationRuns(principal('org-a'));
    expect(listed.map((r) => r.runId)).toEqual(['run-a']);
  });

  it('fails closed when the client registry is unavailable', async () => {
    const { resolver, getThreshold } = setup(false);
    await expect(resolver.siteThreshold('acme.example', principal('org-a'))).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(getThreshold.execute).not.toHaveBeenCalled();
  });
});

describe('ScoringResolver writer weights — per-blog, per-tenant', () => {
  it("recalibrates against the caller's own client's blog", async () => {
    const { resolver, recalibrate } = setup();
    await resolver.recalibrateWriterWeights('acme', 'jane-doe', principal('org-a'));
    expect(recalibrate.execute).toHaveBeenCalledWith('blog-a', 'jane-doe');
  });

  it("refuses another organization's client for both recalibrate and read", async () => {
    const { resolver, recalibrate } = setup();
    await expect(resolver.recalibrateWriterWeights('globex', 'jane-doe', principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(resolver.writerCategoryWeights('globex', 'jane-doe', principal('org-a'))).rejects.toBeInstanceOf(NotFoundException);
    expect(recalibrate.execute).not.toHaveBeenCalled();
  });
});
