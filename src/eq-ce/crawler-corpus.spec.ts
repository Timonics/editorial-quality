/**
 * Specs for the crawler-corpus loader. Uses mkdtemp fixture directories
 * passed via the injectable `home` param — never touches the real
 * ~/.eq-ce/corpus.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCrawlerCorpus } from './crawler-corpus';

const BLOG_UUID = '21761e85-f027-43ae-9584-56bd01e4dfa2';

/** ~60 words so fixtures clear the 50-word editorial floor. */
function articleBody(seed: number): string {
  return (
    `Article number ${seed} opens with a direct question to the reader about money habits, ` +
    `then answers it in the second paragraph with a concrete number pulled from the writer's ` +
    `own experience balancing a household budget. The middle section walks through three ` +
    `specific steps anyone can take this week, each one illustrated with a short anecdote ` +
    `rather than an abstraction. The writer closes by returning to the opening question and ` +
    `showing how the answer changed, ending on a plain imperative sentence that invites the ` +
    `reader to act without any rhetorical flourish or summary paragraph.`
  );
}

function corpusDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    writerSlug: 'tiffanywendelnconnors',
    authorName: 'Tiffany Wendeln Connors',
    source: {
      site: 'www.thepennyhoarder.com',
      authorUrl: 'https://www.thepennyhoarder.com/author/tiffanywendelnconnors/',
      authorSlug: 'tiffanywendelnconnors',
      crawledAt: '2026-10-02T00:00:00.000Z',
    },
    target: { siteUuid: null, blogUuid: BLOG_UUID },
    articles: [1, 2, 3].map((n) => ({
      title: `Article ${n}`,
      url: `https://www.thepennyhoarder.com/article-${n}/`,
      publishedAt: null,
      authorName: 'Tiffany Wendeln Connors',
      text: articleBody(n),
      externalLinks: n, // 1 + 2 + 3 → avg 2
    })),
    ...overrides,
  };
}

describe('loadCrawlerCorpus', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'eq-corpus-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  async function writeCorpus(bucket: string | null, fileName: string, doc: unknown): Promise<void> {
    const dir = bucket ? join(home, bucket) : home;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, fileName), JSON.stringify(doc), 'utf8');
  }

  it('returns null when nothing exists on disk', async () => {
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).resolves.toBeNull();
  });

  it('returns null when the home dir itself is missing', async () => {
    await rm(home, { recursive: true, force: true });
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).resolves.toBeNull();
  });

  it('finds the corpus in the caller-provided bucket', async () => {
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', corpusDoc());
    const corpus = await loadCrawlerCorpus(
      'tiffanywendelnconnors',
      { blogUuid: BLOG_UUID },
      home,
    );
    expect(corpus).not.toBeNull();
    expect(corpus!.writerSlug).toBe('tiffanywendelnconnors');
    expect(corpus!.authorName).toBe('Tiffany Wendeln Connors');
    expect(corpus!.articles).toHaveLength(3);
    expect(corpus!.source.site).toBe('www.thepennyhoarder.com');
    expect(corpus!.target.blogUuid).toBe(BLOG_UUID);
  });

  it('finds the corpus via bucket scan when the caller passes no target', async () => {
    // Regression: the persona use case calls loadCrawlerCorpus without a
    // target, but crawls bucket by blogUuid — without the subdir scan the
    // crawler path was dead in practice.
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', corpusDoc());
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus).not.toBeNull();
    expect(corpus!.articles).toHaveLength(3);
  });

  it('maps crawler article fields to the Article shape', async () => {
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', corpusDoc());
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    const [a] = corpus!.articles;
    expect(a.author).toBe('tiffanywendelnconnors');
    expect(a.title).toBe('Article 1');
    expect(a.body).toContain('Article number 1');
    expect(a.publishedAt).toBeUndefined(); // null in the doc → undefined on Article
    expect(a.externalLinks).toBe(1);
  });

  it('re-derives avgExternalLinksPerArticle from the per-article counts', async () => {
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', corpusDoc());
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus!.avgExternalLinksPerArticle).toBe(2); // (1 + 2 + 3) / 3
  });

  it('returns null avgExternalLinksPerArticle for a pre-signal corpus (no counts on any article)', async () => {
    const doc = corpusDoc({
      articles: (corpusDoc().articles as Array<Record<string, unknown>>).map(
        ({ externalLinks: _externalLinks, ...rest }) => rest,
      ),
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', doc);
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus!.avgExternalLinksPerArticle).toBeNull();
  });

  it('treats a zero link count as a real measurement (0, not null)', async () => {
    const doc = corpusDoc({
      articles: (corpusDoc().articles as Array<Record<string, unknown>>).map((a) => ({
        ...a,
        externalLinks: 0,
      })),
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', doc);
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus!.avgExternalLinksPerArticle).toBe(0);
  });

  it('finds a corpus stored at the home root (no bucket)', async () => {
    await writeCorpus(null, 'tiffanywendelnconnors.json', corpusDoc());
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus).not.toBeNull();
  });

  it('prefers the caller bucket over the scanned buckets', async () => {
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', corpusDoc({ authorName: 'From blog bucket' }));
    await writeCorpus(null, 'tiffanywendelnconnors.json', corpusDoc({ authorName: 'From root' }));
    const corpus = await loadCrawlerCorpus(
      'tiffanywendelnconnors',
      { blogUuid: BLOG_UUID },
      home,
    );
    expect(corpus!.authorName).toBe('From blog bucket');
  });

  it('throws on invalid JSON rather than falling back', async () => {
    await mkdir(join(home, BLOG_UUID), { recursive: true });
    await writeFile(join(home, BLOG_UUID, 'tiffanywendelnconnors.json'), '{not json', 'utf8');
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).rejects.toThrow(/invalid JSON/);
  });

  it('throws when every article has empty text', async () => {
    const doc = corpusDoc({
      articles: [
        { title: 'A', url: 'https://x.test/a', text: '   ' },
        { title: 'B', url: 'https://x.test/b', text: '' },
      ],
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', doc);
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).rejects.toThrow(
      /no usable articles/,
    );
  });

  it('throws when the average is below the editorial word floor', async () => {
    const doc = corpusDoc({
      articles: Array.from({ length: 5 }, (_, i) => ({
        title: `Short ${i}`,
        url: `https://x.test/${i}`,
        text: 'one two three four five six seven eight nine ten',
      })),
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', doc);
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).rejects.toThrow(
      /below the 50-word editorial floor/,
    );
  });

  it('skips articles with empty text but keeps the usable ones', async () => {
    const doc = corpusDoc({
      articles: [
        ...corpusDoc().articles as Array<Record<string, unknown>>,
        { title: 'Empty', url: 'https://x.test/empty', text: '' },
      ],
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', doc);
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus!.articles).toHaveLength(3);
  });

  it('finds a uuid-keyed corpus when looked up by the author uuid', async () => {
    // Crawls run without --writer-slug key the file by EQ_CE_AUTHOR_UUID;
    // the draft flow may only know the uuid at lookup time.
    const doc = corpusDoc({ writerSlug: '11111111-2222-4333-8444-555555555555' });
    await writeCorpus(BLOG_UUID, '11111111-2222-4333-8444-555555555555.json', doc);
    const corpus = await loadCrawlerCorpus('11111111-2222-4333-8444-555555555555', {}, home);
    expect(corpus).not.toBeNull();
    expect(corpus!.articles).toHaveLength(3);
  });

  it('finds a uuid-keyed corpus when looked up by the SOURCE author slug via identity scan', async () => {
    // The file is keyed by target uuid, but the operator may still ask
    // for the voice by the name it was crawled under — source.authorSlug
    // is an identity match too.
    const doc = corpusDoc({
      writerSlug: '11111111-2222-4333-8444-555555555555',
      authorUuid: '11111111-2222-4333-8444-555555555555',
    });
    await writeCorpus(BLOG_UUID, '11111111-2222-4333-8444-555555555555.json', doc);
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus).not.toBeNull();
    expect(corpus!.writerSlug).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('prefers an exact slug filename over an identity match', async () => {
    const exact = corpusDoc({ authorName: 'Exact slug file' });
    const uuidKeyed = corpusDoc({
      writerSlug: '99999999-2222-4333-8444-555555555555',
      authorName: 'Identity scan file',
    });
    await writeCorpus(BLOG_UUID, 'tiffanywendelnconnors.json', exact);
    await writeCorpus(BLOG_UUID, '99999999-2222-4333-8444-555555555555.json', uuidKeyed);
    const corpus = await loadCrawlerCorpus('tiffanywendelnconnors', {}, home);
    expect(corpus!.authorName).toBe('Exact slug file');
  });

  it('throws loudly when the identity scan matches the same author in two blog buckets', async () => {
    // Sentinel round-2 regression: the persona use case calls with no
    // target, so the scan spans every bucket. Two blogs crawling the same
    // source author produced two identity matches and the loader silently
    // returned the sorted-first — i.e. a persona built from the WRONG
    // blog's corpus. Now: loud, actionable throw naming both candidates.
    const OTHER_BLOG_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const uuidKeyed = corpusDoc({
      writerSlug: '11111111-2222-4333-8444-555555555555',
    });
    await writeCorpus(BLOG_UUID, '11111111-2222-4333-8444-555555555555.json', uuidKeyed);
    await writeCorpus(OTHER_BLOG_UUID, '22222222-3333-4444-8555-666666666666.json', uuidKeyed);

    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).rejects.toThrow(
      /matched 2 corpus files[\s\S]*--writer-slug/,
    );
    // The operator must be able to tell the two candidates apart from the message.
    await expect(loadCrawlerCorpus('tiffanywendelnconnors', {}, home)).rejects.toThrow(
      new RegExp(`${BLOG_UUID}.*${OTHER_BLOG_UUID}|${OTHER_BLOG_UUID}.*${BLOG_UUID}`),
    );
  });
});
