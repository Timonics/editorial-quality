/* eslint-disable no-console */
/**
 * A minimal, dependency-free loading indicator for long-running CLI
 * commands (draft, calibrate-threshold, ...) — so an
 * operator isn't left staring at a blank terminal for the tens of
 * seconds (sometimes minutes) these can genuinely take.
 *
 * Deliberately hand-rolled instead of pulling in a package like `ora`
 * — this codebase already added one notably heavy new dependency
 * (Playwright) this session; a spinner doesn't need one at all.
 *
 * TTY-gated: renders nothing at all when stdout isn't a real terminal
 * (piped output, `--out <file>`, CI). That's not just cosmetic — a
 * `\r`-based animation writing into a redirected/piped stream would
 * corrupt `--json` output and log files instead of just being ugly.
 */
const FRAMES = ['|', '/', '-', '\\'];
const FRAME_INTERVAL_MS = 120;

export class Spinner {
  private message: string;
  private frameIndex = 0;
  private readonly startedAtMs = Date.now();
  private intervalHandle: NodeJS.Timeout | undefined;

  constructor(message: string) {
    this.message = message;
  }

  start(): void {
    if (!process.stdout.isTTY || this.intervalHandle) return;
    this.intervalHandle = setInterval(() => this.render(), FRAME_INTERVAL_MS);
  }

  /** Changes the displayed text (e.g. to reflect which real step is running now) — a no-op if not started. */
  update(message: string): void {
    this.message = message;
  }

  /** Clears the spinner line and, if given, prints a plain final message in its place. */
  stop(finalMessage?: string): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
      process.stdout.write('\r' + ' '.repeat(this.lastRenderedLength) + '\r');
    }
    if (finalMessage) console.log(finalMessage);
  }

  private lastRenderedLength = 0;

  private render(): void {
    const elapsedS = ((Date.now() - this.startedAtMs) / 1000).toFixed(0);
    const frame = FRAMES[this.frameIndex % FRAMES.length];
    this.frameIndex += 1;
    const line = `${frame} ${this.message} (${elapsedS}s)`;
    // Pad over any leftover characters from a longer previous line
    // (update() can shorten the message mid-run) before writing the new one.
    process.stdout.write('\r' + line + ' '.repeat(Math.max(0, this.lastRenderedLength - line.length)));
    this.lastRenderedLength = line.length;
  }
}
