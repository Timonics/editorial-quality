/**
 * Converts markdown into HTML. EQ's persona and calibration code measure
 * real articles as HTML (paragraphs, `<a href>` outbound links, stripped
 * prose), so Calliope's block content is rendered through here (via
 * blocks-to-markdown.ts) before it is measured. Covers the same markdown subset
 * scoring/domain/strip-markdown.ts already handles (headings,
 * blockquotes, bullet/numbered lists, bold/italic, inline code, links,
 * horizontal rules) — same "lightweight regex, not a real parser"
 * house style as that file and benchmark/domain/article-structure.ts,
 * good enough for the LLM's own fairly simple, predictable markdown
 * output, not a full CommonMark implementation. Since 2026-10 the subset
 * also covers: GFM pipe tables (header row + `| --- |` separator,
 * optional `:---`/`:---:`/`---:` alignment), fenced code blocks
 * (``` lang, content escaped with NO inline processing), one level of
 * nested lists (indented bullet/numbered lines under a top-level item),
 * and `\|`-escaped pipes inside table cells. Known NON-goals, by design:
 * reference-style (`[text][ref]`) links, HTML passthrough (raw HTML is
 * escaped, never emitted), images (stripped — see renderInline), setext
 * headings, more than one level of list nesting.
 */

interface NestedList {
  ordered: boolean;
  items: string[];
}

interface ListItem {
  text: string;
  /** One level of indentation under this item, if any. */
  children?: NestedList;
}

interface Block {
  type: 'heading' | 'blockquote' | 'ul' | 'ol' | 'hr' | 'table' | 'code' | 'p';
  level?: number;
  items?: ListItem[];
  text?: string;
  /** Fenced code: the language tag (empty string when none) — never escaped into the class. */
  lang?: string;
  /** Table: header cells, per-column alignment, and body rows. */
  headers?: string[];
  aligns?: ('' | 'left' | 'center' | 'right')[];
  rows?: string[][];
}

/** Escapes raw text BEFORE any markdown inline markup is added, so literal `<`/`>`/`&` in the drafted prose can't be mistaken for real HTML once this function's own tags are added afterward. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Attribute-context escaping for the link regex's `href` value below,
 * on top of (not instead of) escapeHtml above — Sentinel review
 * finding (WARN, 2026-08): escapeHtml alone doesn't escape `"`, so a
 * drafted link whose URL contains a literal quote (e.g. from a
 * malformed or adversarial LLM output) could close the `href="..."`
 * attribute early and inject additional attributes into the `<a>` tag.
 */
function escapeHtmlAttribute(text: string): string {
  return text.replace(/"/g, '&quot;');
}

// Placeholder sentinel for held code spans — escapeHtml output can never
// contain \u0000, so restoreCodeSpans cannot false-match real text.
const CODE_SPAN_SENTINEL = '\u0000';

function renderInline(text: string): string {
  // Hold code spans as placeholders until ALL other inline substitutions
  // finish. Previously `code` was substituted first and the bold/italic
  // regexes could still match '*'/'_' INSIDE the <code> content (e.g.
  // `a * b` came out as <code>a <em> b</code>). The escaped code content
  // is inert while held and restored verbatim at the end.
  const codeSpans: string[] = [];
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_match, code: string) => {
    codeSpans.push(`<code>${code}</code>`);
    return `${CODE_SPAN_SENTINEL}${codeSpans.length - 1}${CODE_SPAN_SENTINEL}`;
  });
  out = out
    .replace(/(\*\*\*|___)(.+?)\1/g, '<strong><em>$2</em></strong>')
    .replace(/(\*\*|__)(.+?)\1/g, '<strong>$2</strong>')
    .replace(/(\*|_)(.+?)\1/g, '<em>$2</em>')
    // Strip markdown image syntax entirely BEFORE the link regex below — otherwise its
    // `[text](url)` matcher also matches the `[alt](url)` half of `![alt](url)`, rendering a
    // bare "!" followed by a link instead of an image. This pipeline never gives the drafting
    // LLM real image URLs to reference (no image-search tool exists), so any image markdown
    // it emits on its own would be a fabricated link anyway — there is no legitimate rendering
    // for it here, only removal. Found live, 2026-08-21, while auditing HTML output.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_match, linkText: string, url: string) => `<a href="${escapeHtmlAttribute(url)}">${linkText}</a>`);
  // Built via RegExp rather than a literal so eslint's no-control-regex
  // doesn't flag the \u0000 sentinel (a literal it can't see is safe here
  // by construction — see CODE_SPAN_SENTINEL).
  return out.replace(new RegExp(`${CODE_SPAN_SENTINEL}(\\d+)${CODE_SPAN_SENTINEL}`, 'g'), (_match, idx: string) => codeSpans[Number(idx)]);
}

/**
 * Splits a pipe-table row into trimmed cell strings, honoring `\|`
 * escapes: an escaped pipe is cell content and must NOT split the row.
 * Tolerates a missing leading/trailing pipe (`a | b` as well as `| a | b |`).
 */
function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|\s*$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** A separator row is only dashes, colons, pipes and whitespace (`| --- |:---:|---:|`). */
function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

/** :--- → left, :---: → center, ---: → right, --- → none. */
function cellAlign(cell: string): '' | 'left' | 'center' | 'right' {
  const v = cell.trim();
  if (v.startsWith(':') && v.endsWith(':')) return 'center';
  if (v.startsWith(':')) return 'left';
  if (v.endsWith(':')) return 'right';
  return '';
}

function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraphBuffer: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuffer.length > 0) {
      blocks.push({ type: 'p', text: paragraphBuffer.join(' ') });
      paragraphBuffer = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      flushParagraph();
      i++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }

    if (/^\s*-{3,}\s*$/.test(line)) {
      flushParagraph();
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Fenced code block: ``` optionally followed by a language tag. Content
    // is kept verbatim (escaped at render time) — NO inline markdown inside
    // code. An unclosed fence consumes to EOF, same as most renderers.
    if (/^\s*```/.test(line)) {
      flushParagraph();
      const lang = /^\s*```\s*([^\s`]*)/.exec(line)?.[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // the closing fence (or EOF when unclosed)
      blocks.push({ type: 'code', text: codeLines.join('\n'), lang });
      continue;
    }

    // Lists (bullet and numbered share one parser): consecutive lines whose
    // marker sits at the base indent become top-level items; lines indented
    // FURTHER than the first item nest one level under the previous item.
    // Deeper indentation is still treated as one nesting level — the
    // documented one-level nesting non-goal.
    const firstBullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    const firstNumbered = /^(\s*)\d+\.\s+(.*)$/.exec(line);
    if (firstBullet || firstNumbered) {
      flushParagraph();
      const baseIndent = (firstBullet ?? firstNumbered)![1].length;
      const items: ListItem[] = [{ text: (firstBullet ?? firstNumbered)![2] }];
      i++;
      while (i < lines.length) {
        const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(lines[i]);
        const numbered = /^(\s*)\d+\.\s+(.*)$/.exec(lines[i]);
        const m = bullet ?? numbered;
        if (!m) break;
        if (m[1].length <= baseIndent) {
          items.push({ text: m[2] });
        } else {
          const prev = items[items.length - 1];
          const ordered = numbered !== null;
          if (!prev.children || prev.children.ordered !== ordered) {
            prev.children = { ordered, items: [] };
          }
          prev.children.items.push(m[2]);
        }
        i++;
      }
      blocks.push({ type: firstBullet ? 'ul' : 'ol', items });
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      const quoteLines = [quote[1]];
      i++;
      let next;
      while (i < lines.length && (next = /^\s*>\s?(.*)$/.exec(lines[i]))) {
        quoteLines.push(next[1]);
        i++;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    // Pipe table: a row containing a pipe, IMMEDIATELY followed by a
    // separator row (GitHub-flavored requirement — a lone pipe line is
    // prose, not a table). Consumes every following pipe line as a body
    // row; inline markup inside cells goes through renderInline like any
    // other text.
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushParagraph();
      const headers = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map(cellAlign);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, aligns, rows });
      continue;
    }

    paragraphBuffer.push(line.trim());
    i++;
  }
  flushParagraph();
  return blocks;
}

function renderNestedList(children: NestedList): string {
  const tag = children.ordered ? 'ol' : 'ul';
  return `<${tag}>${children.items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</${tag}>`;
}

function renderBlock(block: Block): string {
  switch (block.type) {
    case 'heading':
      return `<h${block.level}>${renderInline(block.text!)}</h${block.level}>`;
    case 'hr':
      return '<hr>';
    case 'code': {
      // Content is escaped verbatim — no inline markdown inside code. The
      // language tag is whitelisted to word chars/dashes so it can never
      // break out of the class attribute.
      const safeLang = (block.lang ?? '').replace(/[^\w-]/g, '');
      const cls = safeLang ? ` class="language-${safeLang}"` : '';
      return `<pre><code${cls}>${escapeHtml(block.text ?? '')}</code></pre>`;
    }
    case 'ul':
      return `<ul>${block.items!.map((item) => `<li>${renderInline(item.text)}${item.children ? renderNestedList(item.children) : ''}</li>`).join('')}</ul>`;
    case 'ol':
      return `<ol>${block.items!.map((item) => `<li>${renderInline(item.text)}${item.children ? renderNestedList(item.children) : ''}</li>`).join('')}</ol>`;
    case 'blockquote':
      return `<blockquote><p>${renderInline(block.text!)}</p></blockquote>`;
    case 'table': {
      const aligns = block.aligns ?? [];
      const alignAttr = (idx: number) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '');
      const head = (block.headers ?? [])
        .map((h, idx) => `<th${alignAttr(idx)}>${renderInline(h)}</th>`)
        .join('');
      const body = (block.rows ?? [])
        .map((r) => `<tr>${r.map((c, idx) => `<td${alignAttr(idx)}>${renderInline(c)}</td>`).join('')}</tr>`)
        .join('');
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    }
    case 'p':
      return `<p>${renderInline(block.text!)}</p>`;
  }
}

export function markdownToHtml(text: string): string {
  return parseBlocks(text)
    .map(renderBlock)
    .join('\n');
}
