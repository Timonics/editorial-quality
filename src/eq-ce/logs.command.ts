import { promises as fs } from 'fs';
import { join, dirname } from 'path';
import { homedir } from 'os';

/**
 * `eq-ce logs` — list past run records written by RunLogger.
 *
 * Each CLI invocation writes one JSONL record to its own
 * `~/.eq-ce/runs/<uuid>.log` file (see run-logger.ts) — this command
 * just reads that directory back, sorts by timestamp, and optionally
 * filters/limits. Not itself wrapped in the run-lifecycle logger
 * (logging the log-viewer would be a little recursive for no benefit).
 */
export interface RunRecord {
  id: string;
  ts: string;
  subcommand: string;
  flags: Record<string, unknown>;
  api_calls: number;
  cost_usd: number;
  wall_clock_ms: number;
  steps: Array<{ name: string; ts_start: string; ts_end: string; duration_ms: number }>;
  result: 'ok' | 'error';
  error?: string;
}

async function readAllRuns(workspace?: string): Promise<RunRecord[]> {
  const dir = workspace ? join(workspace, 'runs') : join(homedir(), '.eq-ce', 'runs');
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const records: RunRecord[] = [];
  for (const file of files) {
    if (!file.endsWith('.log')) continue;
    try {
      const raw = await fs.readFile(join(dir, file), 'utf-8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        records.push(JSON.parse(line) as RunRecord);
      }
    } catch {
      // Skip an unreadable/corrupt file rather than fail the whole listing.
    }
  }
  return records;
}

export function logsAction(): (rawFlags: Record<string, unknown>) => Promise<void> {
  return async (rawFlags: Record<string, unknown>) => {
    const workspace = rawFlags['workspace'] as string | undefined;
    const limitRaw = rawFlags['limit'];
    const limit = typeof limitRaw === 'string' ? parseInt(limitRaw, 10) : 20;
    const subcommandFilter = rawFlags['subcommand'] as string | undefined;
    const json = Boolean(rawFlags['json']);
    const out = rawFlags['out'] as string | undefined;

    let runs = await readAllRuns(workspace);
    runs.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
    if (subcommandFilter) {
      runs = runs.filter((r) => r.subcommand === subcommandFilter);
    }
    const total = runs.length;
    runs = runs.slice(0, limit);

    const humanSummary =
      runs.length === 0
        ? 'No runs found.'
        : runs
            .map((r) => {
              const errPart = r.error ? ` error="${r.error.slice(0, 60)}"` : '';
              return `${r.ts}  ${r.subcommand.padEnd(10)} ${r.result.padEnd(5)} api_calls=${r.api_calls} cost=$${r.cost_usd.toFixed(2)} ${r.wall_clock_ms}ms${errPart}`;
            })
            .join('\n') + `\n\n(${runs.length} of ${total} total, use --limit / --subcommand to adjust)`;

    const payload = { runs, shown: runs.length, total };
    const content = json ? JSON.stringify(payload, null, 2) + '\n' : humanSummary + '\n';

    if (out) {
      await fs.mkdir(dirname(out), { recursive: true });
      await fs.writeFile(out, content, 'utf-8');
      process.stdout.write(`written to ${out}\n`);
    } else {
      process.stdout.write(content);
    }
  };
}
