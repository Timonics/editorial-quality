/**
 * Parser for reviewed drafts dropped in `~/.eq-ce/ship/<jobId>.md`.
 *
 * The operator workflow (2026-10): articles drafted by eq-ce are reviewed
 * and fixed offline, saved back as one markdown file per ORIGINAL jobId,
 * then shipped one-by-one through the dashboard's ship-to-blog dialog
 * (category/slug/date/image editable at ship time, exactly like a
 * job-ship). These files carry the same YAML-ish frontmatter the draft
 * pipeline writes (`jobId`, `status`, `title`, `excerpt`,
 * `metaDescription`, `tags`, `writerSlug`, …) followed by the markdown
 * body, which still opens with the `# <title>` heading.
 *
 * Deliberately NOT a general YAML parser: only the handful of fields the
 * ship path needs is extracted, with a lenient line scanner. The
 * frontmatter values we skip (`topic`, `warning`, `eqCategories`, …) can
 * span multiple lines and contain `{...}` flow mappings and escaped
 * quotes — pulling in a real YAML dependency for six scalar fields is
 * not worth it, and a lenient scanner cannot be confused by those
 * complex values because it only acts on the keys it knows.
 *
 * Body is kept verbatim (including the leading `# <title>` heading) —
 * the file is the operator's reviewed article; the ship dialog shows it
 * as-is and the operator edits the file, not the parser.
 */

/** Fields the ship path needs, extracted from the frontmatter block. */
export interface ShipFolderDraft {
  jobId: string | null;
  status: string | null;
  writerSlug: string | null;
  title: string | null;
  excerpt: string | null;
  metaDescription: string | null;
  tags: readonly string[];
  /**
   * Ship-stopper holds recorded by the drafting pipeline (batch B4).
   * Files written before B4 have no `holds:` frontmatter line and parse
   * to [] — check `holdsPresent` before trusting that empty list, the
   * ship-folder gate refuses files whose holds line is absent.
   */
  holds: readonly string[];
  /**
   * False when the frontmatter has no `holds:` line at all (pre-B4 files).
   * Distinguishes "the pipeline recorded zero holds" from "the gate has
   * no holds data to evaluate" — the ship-folder command fails closed on
   * the latter.
   */
  holdsPresent: boolean;
  /** Markdown after the closing frontmatter fence, verbatim. */
  body: string;
}

/** Keys we extract. Anything else in the frontmatter is ignored. */
const KNOWN_KEYS = new Set(['jobid', 'status', 'writerslug', 'title', 'excerpt', 'metadescription', 'tags', 'holds']);

/**
 * Splits `---` frontmatter from the markdown body. Returns null when the
 * file does not open with a frontmatter fence — the body is then the
 * whole text and every frontmatter field comes out null (title falls
 * back to the leading H1; the ship gate rejects it if that's missing
 * too).
 */
function splitFrontmatter(text: string): { frontmatter: string | null; body: string } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { frontmatter: null, body: normalized };
  const rest = normalized.slice(4);
  const close = rest.indexOf('\n---');
  if (close === -1) return { frontmatter: null, body: normalized };
  const frontmatter = rest.slice(0, close);
  // Skip the closing fence line itself and any blank lines before the body
  // (the pipeline writes an empty line after the fence).
  const body = rest
    .slice(close + 4)
    .replace(/^\n+/, '')
    .replace(/\n$/, '');
  return { frontmatter, body };
}

/**
 * Scalar unquoting: `"..."` values get their surrounding quotes stripped
 * and `\"` unescaped (the draft pipeline quotes values containing
 * colons). Unparseable or exotic values fall back to the raw line
 * content — lenient by design, this is an operator-facing convenience
 * parser, not a validation gate.
 */
function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1).replace(/\\"/g, '"');
    }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  return v;
}

/** Parses a `[a, b, c]` flow sequence; tolerates quotes and empty items. */
function parseStringList(raw: string): string[] {
  const v = raw.trim();
  if (v.startsWith('[') && v.endsWith(']')) {
    return v
      .slice(1, -1)
      .split(',')
      .map((t) => unquote(t))
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
  }
  const single = unquote(v);
  return single ? [single] : [];
}

export function parseShipFolderMarkdown(text: string): ShipFolderDraft {
  const { frontmatter, body } = splitFrontmatter(text);

  const fields = new Map<string, string>();
  if (frontmatter !== null) {
    for (const line of frontmatter.split('\n')) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s?(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      if (!KNOWN_KEYS.has(key)) continue;
      // First occurrence wins — the pipeline writes each key once.
      if (!fields.has(key)) fields.set(key, m[2]);
    }
  }

  const title = fields.has('title') ? unquote(fields.get('title')!) : leadingHeading(body);

  return {
    jobId: fields.has('jobid') ? unquote(fields.get('jobid')!) : null,
    status: fields.has('status') ? unquote(fields.get('status')!) : null,
    writerSlug: fields.has('writerslug') ? unquote(fields.get('writerslug')!) : null,
    title,
    excerpt: fields.has('excerpt') ? unquote(fields.get('excerpt')!) : null,
    metaDescription: fields.has('metadescription') ? unquote(fields.get('metadescription')!) : null,
    tags: fields.has('tags') ? parseStringList(fields.get('tags')!) : [],
    holds: fields.has('holds') ? parseStringList(fields.get('holds')!) : [],
    holdsPresent: fields.has('holds'),
    body,
  };
}

/**
 * First markdown ATX heading, as the title fallback for files without a
 * `title:` frontmatter line (e.g. FAILED drafts that never produced one).
 * Returns null when there is no `# ` line.
 */
function leadingHeading(body: string): string | null {
  for (const line of body.split('\n')) {
    const m = /^#\s+(.+)$/.exec(line.trim());
    if (m) return m[1].trim();
    if (line.trim() === '') continue;
    return null;
  }
  return null;
}
