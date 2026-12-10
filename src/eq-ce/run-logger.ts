import { promises as fs } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { randomUUID } from 'crypto';

/**
 * Run logger.
 *
 * Writes one JSONL record per CLI invocation to
 * `~/.eq-ce/runs/<run-id>.log` per ZIN-5625 AC bullet 4. The run-id is
 * a UUID; the path can be overridden via --workspace.
 *
 * Record shape:
 *   {
 *     "id": "<uuid>",
 *     "ts": "<ISO8601>",
 *     "subcommand": "research" | ...,
 *     "flags": { ... },
 *     "api_calls": 0,
 *     "cost_usd": 0,
 *     "wall_clock_ms": 0,
 *     "steps": [{ name, ts_start, ts_end, duration_ms }],
 *     "result": "ok" | "error",
 *     "error": "<message>"?
 *   }
 */
export class RunLogger {
  private record: {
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
  } | null = null;
  private startedAt = 0;

  async start(subcommand: string, flags: Record<string, unknown>, workspace?: string): Promise<string> {
    const id = randomUUID();
    const dir = workspace ? join(workspace, 'runs') : join(homedir(), '.eq-ce', 'runs');
    await fs.mkdir(dir, { recursive: true });
    this.record = {
      id,
      ts: new Date().toISOString(),
      subcommand,
      flags,
      api_calls: 0,
      cost_usd: 0,
      wall_clock_ms: 0,
      steps: [],
      result: 'ok',
    };
    this.startedAt = Date.now();
    return id;
  }

  recordStep(name: string, durationMs: number): void {
    if (!this.record) return;
    const ts_end = new Date().toISOString();
    const ts_start = new Date(Date.now() - durationMs).toISOString();
    this.record.steps.push({ name, ts_start, ts_end, duration_ms: durationMs });
  }

  recordApiCall(costUsd = 0): void {
    if (!this.record) return;
    this.record.api_calls += 1;
    this.record.cost_usd += costUsd;
  }

  async finalize(workspace?: string): Promise<void> {
    if (!this.record) return;
    this.record.wall_clock_ms = Date.now() - this.startedAt;
    const dir = workspace ? join(workspace, 'runs') : join(homedir(), '.eq-ce', 'runs');
    const path = join(dir, `${this.record.id}.log`);
    await fs.appendFile(path, JSON.stringify(this.record) + '\n', 'utf-8');
    this.record = null;
  }

  async fail(error: string, workspace?: string): Promise<void> {
    if (!this.record) return;
    this.record.result = 'error';
    this.record.error = error;
    await this.finalize(workspace);
  }
}
