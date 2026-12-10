/**
 * Filesystem access for the operator's reviewed-draft ship folder:
 * `~/.eq-ce/ship/<jobId>.md` (one reviewed markdown article per original
 * draft jobId — the ship-folder workflow documented in
 * domain/ship-folder-draft.ts).
 *
 * Used by TWO consumers that must agree on the location and the parse:
 *   - the dashboard's GraphQL queries (list for the panel, read for the
 *     ship-dialog prefill), and
 *   - the `eq-ce ship-folder` CLI command (the actual write path, spawned
 *     by the /api/ship-folder relay).
 * Single store + single parser keeps them in lockstep.
 *
 * The jobId is validated as a UUID before it ever touches the filesystem
 * (both here and in the relay) so the read path cannot be used to escape
 * the ship directory.
 */
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { parseShipFolderMarkdown, type ShipFolderDraft } from '../../domain/ship-folder-draft';

export const SHIP_FOLDER_HOME = join(homedir(), '.eq-ce', 'ship');

const JOB_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Throws when the id isn't a bare uuid — caller maps to 400/404. */
export function assertShipFolderJobId(jobId: string): string {
  if (!JOB_ID_RE.test(jobId)) {
    throw new Error(`"${jobId}" is not a draft job uuid`);
  }
  return jobId;
}

/** One row of the ship-folder panel list. */
export interface ShipFolderListItem {
  jobId: string;
  status: string | null;
  writerSlug: string | null;
  title: string | null;
  excerpt: string | null;
  fileName: string;
  /** File mtime in epoch millis — the panel sorts newest first. */
  updatedAt: number;
}

/** Full parse of one ship-folder file, plus its fs metadata. */
export interface ShipFolderFile extends ShipFolderDraft {
  fileName: string;
  updatedAt: number;
}

export class ShipFolderStore {
  constructor(private readonly dir: string = SHIP_FOLDER_HOME) {}

  /**
   * All `*.md` files in the ship folder, newest mtime first. A file whose
   * frontmatter can't yield a jobId falls back to the file name — the
   * panel still shows it (the ship gate rejects it later with a clear
   * error). Missing directory means "no reviewed drafts yet", not an
   * error: returns [].
   */
  async list(): Promise<ShipFolderListItem[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const items: ShipFolderListItem[] = [];
    for (const name of entries) {
      if (!name.endsWith('.md')) continue;
      const filePath = join(this.dir, name);
      let stat;
      let parsed;
      try {
        [stat, parsed] = await Promise.all([fs.stat(filePath), fs.readFile(filePath, 'utf-8').then(parseShipFolderMarkdown)]);
      } catch {
        // Unreadable/vanished file mid-scan — skip, the operator can see it
        // on the next refresh. A list panel must not 500 on one bad file.
        continue;
      }
      items.push({
        jobId: parsed.jobId ?? name.replace(/\.md$/, ''),
        status: parsed.status,
        writerSlug: parsed.writerSlug,
        title: parsed.title,
        excerpt: parsed.excerpt,
        fileName: name,
        updatedAt: stat.mtimeMs,
      });
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * Parses `~/.eq-ce/ship/<jobId>.md`. Throws Error('...') with a
   * not-found message when the file is absent; the resolver maps that to
   * NotFoundException.
   */
  async read(jobId: string): Promise<ShipFolderFile> {
    const id = assertShipFolderJobId(jobId);
    const filePath = join(this.dir, `${id}.md`);
    let text: string;
    let stat;
    try {
      [text, stat] = await Promise.all([fs.readFile(filePath, 'utf-8'), fs.stat(filePath)]);
    } catch {
      throw new Error(`No reviewed draft at ${filePath} — drop "<jobId>.md" there first.`);
    }
    return { ...parseShipFolderMarkdown(text), fileName: `${id}.md`, updatedAt: stat.mtimeMs };
  }
}
