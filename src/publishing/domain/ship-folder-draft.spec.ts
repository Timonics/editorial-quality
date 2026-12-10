/**
 * Specs for the ship-folder markdown parser.
 */
import { parseShipFolderMarkdown } from './ship-folder-draft';

/** Modeled on a real ~/.eq-ce/ship/<jobId>.md file (bb4727bd, COMPLETED). */
const REALISTIC = [
  '---',
  'jobId: bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf',
  'status: COMPLETED',
  'title: "GTA 6 pre-load: when it starts and how physical copies work"',
  'excerpt: Digital pre-load opens 12 November 2026, and physical boxes hold a download code.',
  'metaDescription: GTA 6 pre-load opens 12 November 2026, one week before the launch.',
  'tags: [gta-6, grand-theft-auto-vi, preload, ps5]',
  'writerSlug: michael',
  'topic: "A long quoted value: with colons, \\"escaped quotes\\", and commas, kept as-is"',
  'eqCategories: { ACCURACY: 100, CLARITY_READABILITY: 98.97 }',
  'warning: "Insights unavailable, drafted without them: multi-line-looking"',
  'usage: { inputTokens: 58513, outputTokens: 15249 }',
  '---',
  '',
  '# GTA 6 pre-load: when it starts and how physical copies work',
  '',
  'The clock is ticking toward GTA 6\'s 19 November 2026 launch.',
  '',
  '## Digital pre-load',
  '',
  'Digital pre-load opens on 12 November 2026.',
].join('\n');

describe('parseShipFolderMarkdown', () => {
  it('extracts the ship fields from a realistic frontmatter and keeps the body verbatim', () => {
    const d = parseShipFolderMarkdown(REALISTIC);
    expect(d.jobId).toBe('bb4727bd-7ae1-4c66-ab28-932ecc1cc2cf');
    expect(d.status).toBe('COMPLETED');
    expect(d.writerSlug).toBe('michael');
    expect(d.title).toBe('GTA 6 pre-load: when it starts and how physical copies work');
    expect(d.excerpt).toBe('Digital pre-load opens 12 November 2026, and physical boxes hold a download code.');
    expect(d.metaDescription).toBe('GTA 6 pre-load opens 12 November 2026, one week before the launch.');
    expect(d.tags).toEqual(['gta-6', 'grand-theft-auto-vi', 'preload', 'ps5']);
    expect(d.body.startsWith('# GTA 6 pre-load: when it starts')).toBe(true);
    expect(d.body).toContain('## Digital pre-load');
    expect(d.body.endsWith('Digital pre-load opens on 12 November 2026.')).toBe(true);
  });

  it('handles a FAILED draft with no title by falling back to the leading H1', () => {
    const text = ['---', 'jobId: 189a3a81-04b2-48e8-88f6-aa67f8a5e19b', 'status: FAILED', 'writerSlug: michael', '---', '', '# A reviewed title the operator added', '', 'Body.'].join('\n');
    const d = parseShipFolderMarkdown(text);
    expect(d.status).toBe('FAILED');
    expect(d.title).toBe('A reviewed title the operator added');
  });

  it('parses CRLF line endings', () => {
    const d = parseShipFolderMarkdown(REALISTIC.replace(/\n/g, '\r\n'));
    expect(d.status).toBe('COMPLETED');
    expect(d.title).toBe('GTA 6 pre-load: when it starts and how physical copies work');
    expect(d.body).toContain('# GTA 6 pre-load');
  });

  it('returns empty fields and the whole text as body when there is no frontmatter', () => {
    const d = parseShipFolderMarkdown('# Just a title\n\nSome body.');
    expect(d.jobId).toBeNull();
    expect(d.status).toBeNull();
    expect(d.writerSlug).toBeNull();
    expect(d.title).toBe('Just a title');
    expect(d.tags).toEqual([]);
    expect(d.body).toBe('# Just a title\n\nSome body.');
  });

  it('tolerates single-quoted tags and a bare single tag without brackets', () => {
    const d = parseShipFolderMarkdown(['---', "tags: ['gta-6', 'preload']", '---', '# T', '', 'B.'].join('\n'));
    expect(d.tags).toEqual(['gta-6', 'preload']);
    const single = parseShipFolderMarkdown(['---', 'tags: gta-6', '---', '# T', '', 'B.'].join('\n'));
    expect(single.tags).toEqual(['gta-6']);
  });

  it('parses the holds list when present, and defaults to empty when absent (pre-B4 files)', () => {
    const held = parseShipFolderMarkdown(
      ['---', 'status: FAILED', 'holds: [plagiarism-fail, research-collapse]', '---', '# T', '', 'B.'].join('\n'),
    );
    expect(held.holds).toEqual(['plagiarism-fail', 'research-collapse']);
    expect(held.holdsPresent).toBe(true);

    // An explicit empty list means the pipeline recorded zero holds — that
    // must stay distinguishable from a file that never had a holds line.
    const clean = parseShipFolderMarkdown(['---', 'status: COMPLETED', 'holds: []', '---', '# T', '', 'B.'].join('\n'));
    expect(clean.holds).toEqual([]);
    expect(clean.holdsPresent).toBe(true);

    // Ship-folder files written before batch B4 carried no holds line — the
    // parser must not invent holds the gate should evaluate, but it must
    // say the line is absent so the ship-folder gate can fail closed.
    const legacy = parseShipFolderMarkdown(['---', 'status: COMPLETED', '---', '# T', '', 'B.'].join('\n'));
    expect(legacy.holds).toEqual([]);
    expect(legacy.holdsPresent).toBe(false);
  });

  it('first occurrence wins when a key appears twice', () => {
    const d = parseShipFolderMarkdown(['---', 'status: COMPLETED', 'status: FAILED', '---', '# T', '', 'B.'].join('\n'));
    expect(d.status).toBe('COMPLETED');
  });
});
