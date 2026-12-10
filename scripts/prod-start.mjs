/**
 * Production container entrypoint: run the NestJS GraphQL API as a single
 * supervised child process.
 *
 * Why this exists (history): the image used to serve two things — the API
 * plus an operator-dashboard relay (ui/server.js) — so a supervisor owned
 * both. The dashboard later returned as the built ui/ SPA served directly by
 * the API (see src/ui-static.ts), still as part of the API process, so the
 * API remains the container's one foreground process. This script stays as a
 * thin wrapper so the Dockerfile's
 * tini -> supervisor -> child signal chain and its "child died -> container
 * exits non-zero" semantics remain unchanged.
 *
 * The supervisor is deliberately dumb: stdio inherited, SIGTERM/SIGINT
 * forwarded to the child, and the child exiting on its own tears the
 * container down so the orchestrator restarts it instead of limping. node
 * stays the direct parent; no npm wrapper, no shell, so signal semantics
 * stay clean.
 *
 * tini note (Dockerfile): ENTRYPOINT is tini, so PID 1 is tini -> this
 * script -> the API child. tini forwards the container stop signal here,
 * this script forwards it to the child.
 */
import { spawn } from 'node:child_process';

const children = [spawn(process.execPath, ['dist/main.js'], { stdio: 'inherit' })];

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

for (const child of children) {
  // A spawn that fails synchronously (ENOENT on the child path, EACCES,
  // etc.) emits an 'error' event on the ChildProcess, not an 'exit'. Route
  // spawn failures through the same shutdown path.
  child.on('error', (err) => {
    if (shuttingDown) return;
    console.error(
      `[prod-start] failed to spawn ${child.spawnargs[1]}: ${err.message} — shutting down the container`,
    );
    shutdown('SIGTERM');
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    // The API died on its own — exit non-zero so the orchestrator restarts
    // the container instead of limping.
    console.error(
      `[prod-start] child ${child.spawnargs[1]} exited unexpectedly (code=${code} signal=${signal}) — shutting down the container`,
    );
    shutdown('SIGTERM');
    process.exit(code ?? 1);
  });
}
