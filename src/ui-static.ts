import type { Express, Request, Response, NextFunction } from 'express';
// Namespace import, not a default import: tsconfig has esModuleInterop off, so
// `import express from` compiles to express_1.default — which Express 5's CJS
// wrapper does not define (it sets __esModule with named exports only).
import * as express from 'express';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** Minimal logger surface — accepts both @nestjs/common Logger and nestjs-pino's. */
interface Log {
  log(message: string): void;
}

/**
 * Serves the built EQ dashboard (ui/, Vite output) from the SAME process and
 * port as the GraphQL API, so a deployment exposes one origin: the UI at /
 * and /graphql (plus /health) on the API. The UI is a
 * pure relative-path client (fetch('/graphql')),
 * so no build-time configuration changes when it is served this way.
 *
 * The dashboard is OPTIONAL at runtime: when the dist directory is absent the
 * API boots exactly as before (API-only image, eq-ce CLI, dev watch without
 * a UI build). Nothing outside this file depends on it.
 *
 * Mount order (called from main.ts between create() and listen()): the
 * express instance already has Apollo's /graphql middleware mounted (Nest
 * drivers attach during module init), and Nest's own middleware + controller
 * routes bind at listen() — i.e. AFTER this. So static files answer first,
 * everything else passes through to the API; the fallback still skips the
 * API-owned prefixes so a GET /graphql (Apollo landing) and /health probes
 * are never shadowed even if mount order ever changes.
 */

// API-owned prefixes the dashboard must never shadow.
const API_PATH_PREFIXES = ['/graphql', '/health'];

function resolveDistDir(): string {
  const configured = process.env.UI_DIST_DIR?.trim();
  if (!configured) return join(process.cwd(), 'ui', 'dist');
  return isAbsolute(configured) ? configured : join(process.cwd(), configured);
}

export function mountDashboardIfBuilt(httpApp: Express, logger: Log): void {
  const distDir = resolveDistDir();
  if (!existsSync(distDir)) {
    // Not an error: the API-only image and local dev/CLI boots have no UI.
    return;
  }

  httpApp.use(
    express.static(distDir, {
      index: 'index.html',
      setHeaders(res, filePath) {
        // Vite content-hashes its /assets files (safe to cache forever); the
        // index.html shell must always revalidate so new deploys are picked up.
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
        else res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  httpApp.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (API_PATH_PREFIXES.some((p) => req.path.startsWith(p))) return next();
    res.sendFile(join(distDir, 'index.html'));
  });

  logger.log(`EQ dashboard served from ${distDir} at / (api paths /graphql, /health unaffected)`);
}
