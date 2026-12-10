import { markdownToHtml } from './markdown-to-html';

/**
 * Calliope stores article content as a CMS-agnostic JSON block list:
 * 1-200 blocks of `{ type, data }` (see calliope docs/API.md "Article
 * content"). Inline formatting (bold, links, code spans) stays as markdown
 * inside block text — renderers own per-type rendering — so nothing here is
 * tied to one editor's vocabulary.
 *
 * markdownToBlocks mirrors calliope's own src/generation/domain/
 * markdown-to-blocks.ts (so EQ-written articles look exactly like the ones
 * calliope's own pipeline writes) and adds GFM pipe tables, which EQ drafts
 * use. blocksToMarkdown is the inverse, used to measure real articles with
 * the same HTML-based persona/scoring code EQ always used (blocksToHtml).
 */
export interface ContentBlock {
  readonly type: string;
  readonly data: Record<string, unknown>;
}

/** Calliope's limits (articleContentSchema). */
export const MAX_BLOCKS = 200;
const MAX_DATA_KEYS = 100;

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const BULLET_RE = /^\s*[-*+]\s+(.+)$/;
const NUMBERED_RE = /^\s*\d+\.\s+(.+)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const FENCE_RE = /^```(\w*)$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

const isTableRow = (line: string): boolean => line.trim().startsWith('|') || line.includes(' | ');

/** Converts a drafted markdown body into Calliope block content. Throws when the result breaks Calliope's content contract. */
export function markdownToBlocks(markdown: string): ContentBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: ContentBlock[] = [];
  let paragraph: string[] = [];
  let list: { style: 'bullet' | 'ordered'; items: string[] } | null = null;
  let code: string[] | null = null;
  let codeLang = '';

  const flushParagraph = (): void => {
    const text = paragraph.join(' ').trim();
    paragraph = [];
    if (text !== '') blocks.push({ type: 'paragraph', data: { text } });
  };
  const flushList = (): void => {
    if (list) blocks.push({ type: 'list', data: { style: list.style, items: list.items } });
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (code !== null) {
      if (FENCE_RE.test(line)) {
        blocks.push({ type: 'code', data: { code: code.join('\n'), language: codeLang || null } });
        code = null;
        codeLang = '';
      } else {
        code.push(line);
      }
      continue;
    }

    const fence = line.match(FENCE_RE);
    if (fence) {
      flushParagraph();
      flushList();
      code = [];
      codeLang = fence[1] ?? '';
      continue;
    }

    if (line.trim() === '') {
      flushParagraph();
      flushList();
      continue;
    }

    // GFM pipe table: a header row followed by a `| --- |` separator row.
    if (isTableRow(line) && i + 1 < lines.length && TABLE_SEPARATOR_RE.test(lines[i + 1])) {
      flushParagraph();
      flushList();
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() !== '' && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      i--; // the for-loop's i++ lands on the line after the table
      blocks.push({ type: 'table', data: { header, rows } });
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ type: 'heading', data: { level: heading[1].length, text: heading[2].trim() } });
      continue;
    }

    const image = line.trim().match(IMAGE_RE);
    if (image) {
      flushParagraph();
      flushList();
      blocks.push({ type: 'image', data: { url: image[2], alt: image[1] } });
      continue;
    }

    const bullet = line.match(BULLET_RE);
    const numbered = bullet ? null : line.match(NUMBERED_RE);
    if (bullet || numbered) {
      flushParagraph();
      const style = bullet ? 'bullet' : 'ordered';
      if (list === null || list.style !== style) {
        flushList();
        list = { style, items: [] };
      }
      list.items.push((bullet ?? numbered)![1].trim());
      continue;
    }

    const quote = line.match(QUOTE_RE);
    if (quote) {
      flushParagraph();
      flushList();
      const text = quote[1].trim();
      if (text !== '') blocks.push({ type: 'quote', data: { text } });
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  if (code !== null) blocks.push({ type: 'code', data: { code: code.join('\n'), language: codeLang || null } });
  flushList();
  flushParagraph();

  assertContentContract(blocks);
  return blocks;
}

/**
 * Calliope rejects content outside 1-200 blocks of { type (1-200 chars), data (object, <=100 keys) }.
 * Checked here so a bad draft fails with a clear message before any network call.
 */
export function assertContentContract(blocks: readonly ContentBlock[]): void {
  if (blocks.length === 0) {
    throw new Error('the article body converted to zero content blocks — nothing to write');
  }
  if (blocks.length > MAX_BLOCKS) {
    throw new Error(
      `the article body converted to ${blocks.length} content blocks; Calliope accepts at most ${MAX_BLOCKS}. ` +
        'Shorten the article or merge paragraphs.',
    );
  }
  for (const block of blocks) {
    if (typeof block.type !== 'string' || block.type.length === 0 || block.type.length > 200) {
      throw new Error(`invalid content block type: ${JSON.stringify(block.type)}`);
    }
    if (typeof block.data !== 'object' || block.data === null || Object.keys(block.data).length > MAX_DATA_KEYS) {
      throw new Error(`invalid content block data for a "${block.type}" block`);
    }
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const escapeCell = (cell: unknown): string => str(cell).replace(/\|/g, '\\|');

/**
 * Renders Calliope block content back to markdown. Known types round-trip
 * with markdownToBlocks; an unknown type contributes its `text` (if any) as
 * a paragraph — never invented prose.
 */
export function blocksToMarkdown(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { type, data } = raw as { type?: unknown; data?: unknown };
    const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
    switch (type) {
      case 'heading': {
        const level = Math.min(Math.max(Number(d.level) || 2, 1), 6);
        parts.push(`${'#'.repeat(level)} ${str(d.text)}`);
        break;
      }
      case 'list': {
        const items = Array.isArray(d.items) ? d.items : [];
        const ordered = d.style === 'ordered';
        parts.push(items.map((item, i) => `${ordered ? `${i + 1}.` : '-'} ${str(item)}`).join('\n'));
        break;
      }
      case 'quote':
        parts.push(`> ${str(d.text)}`);
        break;
      case 'code':
        parts.push(`\`\`\`${str(d.language)}\n${str(d.code)}\n\`\`\``);
        break;
      case 'image':
        parts.push(`![${str(d.alt)}](${str(d.url)})`);
        break;
      case 'table': {
        const header = Array.isArray(d.header) ? d.header : [];
        const rows = Array.isArray(d.rows) ? d.rows : [];
        if (header.length === 0) break;
        const line = (cells: unknown[]): string => `| ${cells.map(escapeCell).join(' | ')} |`;
        parts.push(
          [line(header), `| ${header.map(() => '---').join(' | ')} |`, ...rows.map((r) => line(Array.isArray(r) ? r : []))].join('\n'),
        );
        break;
      }
      default:
        if (str(d.text).trim() !== '') parts.push(str(d.text));
    }
  }
  return parts.filter((p) => p.trim() !== '').join('\n\n');
}

/** Block content as HTML — the form EQ's persona and calibration measurements read. */
export function blocksToHtml(content: unknown): string {
  return markdownToHtml(blocksToMarkdown(content));
}
