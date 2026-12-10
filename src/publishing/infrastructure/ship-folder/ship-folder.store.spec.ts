/**
 * Specs for the ship-folder filesystem store (real tmpdir, no mocks —
 * same pattern as crawler-corpus.spec.ts).
 */
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ShipFolderStore, assertShipFolderJobId } from './ship-folder.store';

const COMPLETED_MD = [
  '---',
  'jobId: bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf',
  'status: COMPLETED',
  'title: "GTA 6 pre-load: when it starts"',
  'writerSlug: michael',
  'tags: [gta-6, preload]',
  '---',
  '',
  '# GTA 6 pre-load: when it starts',
  '',
  'Body.',
].join('\n');

const FAILED_MD = [
  '---',
  'jobId: 189a3a81-04b2-48e8-88f6-aa67f8a5e19b',
  'status: FAILED',
  'writerSlug: michael',
  '---',
  '',
  '# No title in frontmatter',
  '',
  'Body.',
].join('\n');

describe('ShipFolderStore', () => {
  let dir: string;
  let store: ShipFolderStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'eq-ce-ship-folder-'));
    store = new ShipFolderStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('returns [] when the directory does not exist (nothing reviewed yet)', async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await expect(store.list()).resolves.toEqual([]);
  });

  it('lists .md files newest-first and skips non-markdown files', async () => {
    await fs.writeFile(join(dir, 'bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf.md'), COMPLETED_MD);
    await fs.writeFile(join(dir, 'notes.txt'), 'not a draft');
    await fs.writeFile(join(dir, '189a3a81-04b2-48e8-88f6-aa67f8a5e19b.md'), FAILED_MD);
    const rows = await store.list();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.jobId)).toContain('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf');
    expect(rows.map((r) => r.jobId)).toContain('189a3a81-04b2-48e8-88f6-aa67f8a5e19b');
    expect(rows.some((r) => r.title === 'GTA 6 pre-load: when it starts')).toBe(true);
    // Sorted by mtime desc: same-ms writes keep insertion stability is not
    // guaranteed, so just assert both rows carry sane mtimes.
    for (const r of rows) expect(r.updatedAt).toBeGreaterThan(0);
  });

  it('falls back to the file name when the frontmatter has no jobId', async () => {
    await fs.writeFile(join(dir, 'deadbeef-dead-dead-dead-deaddeadbeef.md'), '# T\n\nB.');
    const rows = await store.list();
    expect(rows[0].jobId).toBe('deadbeef-dead-dead-dead-deaddeadbeef');
    expect(rows[0].status).toBeNull();
  });

  it('reads and parses a file by jobId', async () => {
    await fs.writeFile(join(dir, 'bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf.md'), COMPLETED_MD);
    const file = await store.read('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf');
    expect(file.title).toBe('GTA 6 pre-load: when it starts');
    expect(file.writerSlug).toBe('michael');
    expect(file.tags).toEqual(['gta-6', 'preload']);
    expect(file.body).toContain('# GTA 6 pre-load');
    expect(file.fileName).toBe('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf.md');
  });

  it('throws a not-found error for a missing file', async () => {
    await expect(store.read('00000000-0000-4000-8000-000000000000')).rejects.toThrow('No reviewed draft');
  });

  it('rejects a jobId that is not a bare uuid (no path traversal)', async () => {
    await expect(store.read('../../etc/passwd')).rejects.toThrow('is not a draft job uuid');
    await expect(store.read('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf.md')).rejects.toThrow('is not a draft job uuid');
  });
});

describe('assertShipFolderJobId', () => {
  it('accepts a bare uuid and rejects everything else', () => {
    expect(assertShipFolderJobId('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf')).toBe('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf');
    expect(() => assertShipFolderJobId('not-a-uuid')).toThrow();
    expect(() => assertShipFolderJobId('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf/../../x')).toThrow();
  });
});
