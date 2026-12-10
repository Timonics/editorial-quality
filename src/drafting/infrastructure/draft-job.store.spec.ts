import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DraftJobStore } from './draft-job.store';
import { DraftJobStatus } from '../presentation/graphql/draft-job.type';

describe('DraftJobStore artifacts (research bundle slot)', () => {
  let store: DraftJobStore;
  let jobId: string;
  /** Injected artifact base dir — the suite must never touch the real ~/.eq-ce cache (sentinel review WARN 2026-10-27). */
  let baseDir: string;

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eq-draft-artifacts-'));
    store = new DraftJobStore(baseDir);
    jobId = `artifact-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    store.create(jobId);
  });

  afterEach(async () => {
    await store.clearArtifacts(jobId);
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it('round-trips a saved artifact in memory (same reference)', async () => {
    const bundle = { fingerprint: 'fp', createdAt: new Date().toISOString() };
    await store.saveArtifact(jobId, 'researchBundle', bundle);
    expect(await store.getArtifact(jobId, 'researchBundle')).toBe(bundle);
  });

  it('returns undefined for an unknown job or key', async () => {
    expect(await store.getArtifact(jobId, 'researchBundle')).toBeUndefined();
    expect(await store.getArtifact('no-such-job', 'researchBundle')).toBeUndefined();
  });

  it('clearArtifacts drops the slot so later lookups miss', async () => {
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'fp' });
    await store.clearArtifacts(jobId);
    expect(await store.getArtifact(jobId, 'researchBundle')).toBeUndefined();
  });

  it('keys artifacts per job — two jobs never share a slot', async () => {
    store.create('other-job');
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'a' });
    await store.saveArtifact('other-job', 'researchBundle', { fingerprint: 'b' });
    expect(await store.getArtifact(jobId, 'researchBundle')).toEqual({ fingerprint: 'a' });
    expect(await store.getArtifact('other-job', 'researchBundle')).toEqual({ fingerprint: 'b' });
    await store.clearArtifacts('other-job');
  });

  it('rejects a disk-mirrored artifact older than the TTL (stale research is not revived)', async () => {
    // Seed the disk mirror directly, bypassing the in-memory slot, with a
    // bundle whose createdAt is well past the 24h default TTL.
    const file = path.join(baseDir, `${jobId}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const staleIso = new Date(Date.now() - 25 * 3_600_000).toISOString();
    fs.writeFileSync(file, JSON.stringify({ researchBundle: { fingerprint: 'fp', createdAt: staleIso } }), {
      encoding: 'utf-8',
    });

    const freshStore = new DraftJobStore(baseDir);
    expect(await freshStore.getArtifact(jobId, 'researchBundle')).toBeUndefined();
  });

  it('rejects a disk-mirrored artifact with no createdAt (legacy mirrors must not bypass the TTL)', async () => {
    const file = path.join(baseDir, `${jobId}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ researchBundle: { fingerprint: 'fp' } }), { encoding: 'utf-8' });

    const freshStore = new DraftJobStore(baseDir);
    expect(await freshStore.getArtifact(jobId, 'researchBundle')).toBeUndefined();
  });

  it('adopts a fresh disk-mirrored artifact into memory without re-writing the mirror', async () => {
    const file = path.join(baseDir, `${jobId}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const freshIso = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify({ researchBundle: { fingerprint: 'fp', createdAt: freshIso } }), {
      encoding: 'utf-8',
    });

    const freshStore = new DraftJobStore(baseDir);
    const writeSpy = jest.spyOn(fs, 'writeFileSync');
    const hit = (await freshStore.getArtifact(jobId, 'researchBundle')) as { fingerprint: string };
    expect(hit.fingerprint).toBe('fp');
    // Second read is served from the now-populated in-memory slot.
    expect(await freshStore.getArtifact(jobId, 'researchBundle')).toBe(hit);
    // The adoption must not have re-written the file (sentinel review WARN
    // 2026-10-27: adopt, don't rewrite).
    expect(writeSpy).not.toHaveBeenCalled();
    writeSpy.mockRestore();
  });

  it('a jobId containing path separators cannot escape the cache dir (write or remove)', async () => {
    // Sentinel review WARN 2026-10-27: '../../evil' as a jobId must not make
    // saveArtifact write outside baseDir nor clearArtifacts rmSync an
    // out-of-tree path. The jobId is encoded into a single flat filename.
    const evil = '../../evil-traversal';
    await store.saveArtifact(evil, 'researchBundle', { fingerprint: 'fp' });
    expect(fs.readdirSync(baseDir)).toEqual([`${encodeURIComponent(evil)}.json`]);
    expect(fs.existsSync(path.resolve(baseDir, `${evil}.json`))).toBe(false);
    expect(await store.getArtifact(evil, 'researchBundle')).toEqual({ fingerprint: 'fp' });
    await store.clearArtifacts(evil);
    expect(fs.readdirSync(baseDir)).toEqual([]);
  });
});

describe('DraftJobStore artifacts — Postgres path (draft_job_artifacts)', () => {
  let store: DraftJobStore;
  let jobId: string;
  let baseDir: string;
  /** In-memory stand-in for the Prisma delegate — no real database in unit tests. */
  let rows: Map<string, { data: unknown; createdAt: Date }>;
  let upsert: jest.Mock;
  let findUnique: jest.Mock;
  let deleteMany: jest.Mock;
  const hadDbUrl = process.env.DATABASE_URL;

  function fakePrisma() {
    rows = new Map();
    upsert = jest.fn().mockImplementation(({ where, create }: { where: { jobId_key: { jobId: string; key: string } }; create: { data: unknown; createdAt?: Date } }) => {
      rows.set(`${where.jobId_key.jobId}/${where.jobId_key.key}`, { data: create.data, createdAt: new Date() });
      return Promise.resolve({});
    });
    findUnique = jest.fn().mockImplementation(({ where }: { where: { jobId_key: { jobId: string; key: string } } }) => {
      const hit = rows.get(`${where.jobId_key.jobId}/${where.jobId_key.key}`);
      return Promise.resolve(hit ? { jobId: where.jobId_key.jobId, key: where.jobId_key.key, data: hit.data, createdAt: hit.createdAt } : null);
    });
    deleteMany = jest.fn().mockImplementation(({ where }: { where: { jobId: string } }) => {
      for (const key of [...rows.keys()]) {
        if (key.startsWith(`${where.jobId}/`)) rows.delete(key);
      }
      return Promise.resolve({ count: 0 });
    });
    return {
      draftJobArtifact: { upsert, findUnique, deleteMany },
    } as unknown as import('../../common/prisma/prisma.service').PrismaService;
  }

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eq-draft-artifacts-db-'));
    jobId = `db-artifact-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    process.env.DATABASE_URL = 'postgresql://unit-test/eq_ce';
  });

  afterEach(async () => {
    await store.clearArtifacts(jobId);
    fs.rmSync(baseDir, { recursive: true, force: true });
    if (hadDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = hadDbUrl;
  });

  it('persists to Postgres (not the disk mirror) and reads back across a fresh store instance', async () => {
    // Two store instances share one backing fake — instance 1 writes, a
    // brand-new instance 2 reads: the cross-process / cross-replica resume
    // seam, with no disk mirror involved.
    const shared = fakePrisma();
    const ref1 = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    const store1 = new DraftJobStore(baseDir, ref1);
    store = store1; // afterEach cleanup
    store1.create(jobId);
    const bundle = { fingerprint: 'fp-db', createdAt: new Date().toISOString() };
    await store1.saveArtifact(jobId, 'researchBundle', bundle);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(baseDir)).toEqual([]); // no disk mirror write

    const ref2 = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    const store2 = new DraftJobStore(baseDir, ref2);
    expect(await store2.getArtifact(jobId, 'researchBundle')).toEqual(bundle);
    expect(fs.readdirSync(baseDir)).toEqual([]);
  });

  it('reuses the in-memory slot without hitting Postgres on a warm read', async () => {
    const shared = fakePrisma();
    const moduleRef = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    store = new DraftJobStore(baseDir, moduleRef);
    store.create(jobId);
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'fp', createdAt: new Date().toISOString() });
    const callsAfterSave = findUnique.mock.calls.length;
    await store.getArtifact(jobId, 'researchBundle');
    await store.getArtifact(jobId, 'researchBundle');
    expect(findUnique.mock.calls.length).toBe(callsAfterSave);
  });

  it('clearArtifacts deletes the Postgres rows', async () => {
    const shared = fakePrisma();
    const moduleRef = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    store = new DraftJobStore(baseDir, moduleRef);
    store.create(jobId);
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'fp', createdAt: new Date().toISOString() });
    await store.clearArtifacts(jobId);
    expect(deleteMany).toHaveBeenCalledWith({ where: { jobId } });
    expect(await store.getArtifact(jobId, 'researchBundle')).toBeUndefined();
  });

  it('a stale Postgres row (past the TTL, judged by the ROW stamp) is pruned and not revived', async () => {
    // The row's createdAt — not the payload's — is the authoritative TTL
    // clock (sentinel review NIT 2026-10-28); the save path stamps it fresh
    // on every upsert, so a stale scenario is simulated by aging the row
    // in place after the save.
    const shared = fakePrisma();
    const moduleRef = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    store = new DraftJobStore(baseDir, moduleRef);
    store.create(jobId);
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'fp', createdAt: new Date().toISOString() });
    rows.set(`${jobId}/researchBundle`, {
      data: { fingerprint: 'fp', createdAt: new Date().toISOString() },
      createdAt: new Date(Date.now() - 25 * 3_600_000),
    });
    // Bypass the in-memory slot to simulate a later read on a fresh process.
    const store2 = new DraftJobStore(baseDir, { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef);
    expect(await store2.getArtifact(jobId, 'researchBundle')).toBeUndefined();
  });

  it('serves the disk mirror on read when the DB write failed — the save fallback is not write-only (sentinel CRITICAL 2026-10-28)', async () => {
    // Transient DB outage at save time: upsert rejects, so the save falls
    // back to the disk mirror. A later read on a fresh store whose DB has no
    // row (findUnique → null) must fall through to the disk mirror and return
    // the bundle — before the fix the DB branch returned undefined on a miss
    // and the mirrored value was silently lost.
    const failing = {
      draftJobArtifact: {
        upsert: jest.fn().mockRejectedValue(new Error('connection refused')),
        findUnique: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as import('../../common/prisma/prisma.service').PrismaService;
    const store1 = new DraftJobStore(baseDir, { get: jest.fn().mockReturnValue(failing) } as unknown as import('@nestjs/core').ModuleRef);
    store = store1; // afterEach cleanup
    store1.create(jobId);
    const bundle = { fingerprint: 'fp-db-outage', createdAt: new Date().toISOString() };
    await store1.saveArtifact(jobId, 'researchBundle', bundle);
    expect(fs.readdirSync(baseDir)).toEqual([`${jobId}.json`]);

    const store2 = new DraftJobStore(baseDir, { get: jest.fn().mockReturnValue(failing) } as unknown as import('@nestjs/core').ModuleRef);
    expect(await store2.getArtifact(jobId, 'researchBundle')).toEqual(bundle);
  });

  it('a stale Postgres row falls through to a fresher disk-mirror copy (sentinel WARN 2026-10-28)', async () => {
    // Row present in Postgres but past the TTL, fresh copy in the disk
    // mirror: the read must serve the disk copy, not discard it.
    const shared = fakePrisma();
    const moduleRef = { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef;
    store = new DraftJobStore(baseDir, moduleRef);
    store.create(jobId);
    await store.saveArtifact(jobId, 'researchBundle', { fingerprint: 'fp-db', createdAt: new Date().toISOString() });
    rows.set(`${jobId}/researchBundle`, {
      data: { fingerprint: 'fp-db', createdAt: new Date().toISOString() },
      createdAt: new Date(Date.now() - 25 * 3_600_000),
    });
    const diskBundle = { fingerprint: 'fp-disk', createdAt: new Date().toISOString() };
    fs.writeFileSync(path.resolve(baseDir, `${jobId}.json`), JSON.stringify({ researchBundle: diskBundle }), { encoding: 'utf-8' });
    const store2 = new DraftJobStore(baseDir, { get: jest.fn().mockReturnValue(shared) } as unknown as import('@nestjs/core').ModuleRef);
    expect(await store2.getArtifact(jobId, 'researchBundle')).toEqual(diskBundle);
  });

  it('falls back to the disk mirror when PrismaService is not registered (CLI graph)', async () => {
    delete process.env.DATABASE_URL;
    const moduleRef = { get: jest.fn().mockReturnValue(undefined) } as unknown as import('@nestjs/core').ModuleRef;
    store = new DraftJobStore(baseDir, moduleRef);
    store.create(jobId);
    const bundle = { fingerprint: 'fp-cli', createdAt: new Date().toISOString() };
    await store.saveArtifact(jobId, 'researchBundle', bundle);
    expect(fs.readdirSync(baseDir)).toEqual([`${jobId}.json`]);
    const store2 = new DraftJobStore(baseDir, moduleRef);
    expect(await store2.getArtifact(jobId, 'researchBundle')).toEqual(bundle);
  });
});

describe('DraftJobStore.list (draftJobs query backing)', () => {
  let store: DraftJobStore;

  beforeEach(() => {
    store = new DraftJobStore();
  });

  function seed(jobs: Array<{ id: string; blogUuid?: string | null; status?: import('../presentation/graphql/draft-job.type').DraftJobStatus }>) {
    let startedAt = 1_700_000_000_000;
    for (const j of jobs) {
      store.create(j.id);
      // startedAt is seeded explicitly: Date.now() can repeat within a single
      // millisecond, which would make the newest-first order ambiguous.
      store.update(j.id, { startedAt: startedAt++ });
      if (j.blogUuid !== undefined) store.update(j.id, { blogUuid: j.blogUuid });
      if (j.status) store.update(j.id, { status: j.status });
    }
  }

  it('returns jobs newest-first by startedAt', () => {
    seed([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    const ids = store.list().map((j) => j.jobId);
    // Map iteration order is insertion order; startedAt is monotonic per create() call.
    expect(ids).toEqual(['c', 'b', 'a']);
    expect(store.list().every((j) => typeof j.startedAt === 'number')).toBe(true);
  });

  it('filters by blogUuid (exact match, null jobs excluded when a uuid is given)', () => {
    seed([
      { id: 'a', blogUuid: 'blog-1' },
      { id: 'b', blogUuid: null },
      { id: 'c', blogUuid: 'blog-2' },
    ]);
    expect(store.list({ blogUuid: 'blog-1' }).map((j) => j.jobId)).toEqual(['a']);
  });

  it('filters by status', () => {
    seed([
      { id: 'a', status: DraftJobStatus.COMPLETED },
      { id: 'b', status: DraftJobStatus.DRAFTING },
      { id: 'c', status: DraftJobStatus.COMPLETED },
    ]);
    expect(store.list({ status: DraftJobStatus.COMPLETED }).map((j) => j.jobId)).toEqual(['c', 'a']);
  });

  it('caps results at limit, defaulting to 50', () => {
    seed(Array.from({ length: 60 }, (_, i) => ({ id: `j${i}` })));
    expect(store.list()).toHaveLength(50);
    expect(store.list({ limit: 5 })).toHaveLength(5);
    expect(store.list({ limit: 0 })).toHaveLength(50);
  });
});
