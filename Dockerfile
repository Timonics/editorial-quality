# =============================================================================
# Production Dockerfile for eq-ce (editorial-quality) — NestJS GraphQL API + CLI
# =============================================================================
# Multi-stage: deps / builder / ui-builder / prod-deps / runner.
#
#   - npm instead of yarn: package-lock.json is authoritative. The full
#     build tree is installed in `deps`, a runtime-only tree in
#     `prod-deps` — devDependencies (jest, eslint, @nestjs/cli toolchain)
#     never reach the runner image, which is what keeps trivy findings on
#     the published image limited to code that actually runs in production.
#   - Every dependency is on the public npm registry (including
#     @timonics/auth-guard), so the build needs no registry credentials.
#   - The runner strips the package-manager toolchain (npm/corepack) —
#     their own dependency trees are a frequent CRITICAL/HIGH trivy source
#     and nothing at runtime installs packages.
#   - The runner serves ONE process: the GraphQL API on PORT (3000). The EQ
#     dashboard (ui/) is built in the ui-builder stage and served as static
#     files by that same API process at / (src/ui-static.ts); when the dist
#     is absent the container boots API-only. scripts/prod-start.mjs
#     supervises the single API child so the tini -> supervisor -> child
#     signal chain and the "child died -> container exits non-zero" semantics
#     stay intact.
#   - ENTRYPOINT is tini (PID 1) and CMD is `node scripts/prod-start.mjs`
#     (not via npm): npm is gone from the image, tini forwards SIGTERM to
#     the supervisor, and the supervisor forwards it to the child.
#
# All service configuration is read from the CONTAINER ENVIRONMENT at process
# start and validated by src/config/env.schema.ts. NOTHING service-related is
# baked into this image — every value is injected at container start
# (`docker run --env-file .env` / k8s configmap+secret / your deploy system).
# Per-client settings (each blog's own LLM and Cerberus app) live in EQ's own
# Postgres (client_configs rows, managed via the setClientConfig GraphQL
# mutation); the env values below are the deployment-wide FALLBACKS.
#
# INJECT AT DEPLOY (validated at boot; * = required in production):
#   CERBERUS_JWKS_URL *        (Cerberus JWKS — every API call carries a Cerberus JWT)
#   CERBERUS_ISSUER / CERBERUS_AUDIENCE   (defaults: cerberus / cerberus-clients)
#   CERBERUS_TOKEN_URL *       (client_credentials token endpoint, POST /v1/oauth/token)
#   CERBERUS_APP_ID / CERBERUS_APP_SECRET (default Cerberus app EQ calls Calliope
#                              as; APP_SECRET is a real secret — use your deploy
#                              system's secret mechanism, never a build arg)
#   CERBERUS_APP_SCOPE         (default content:write)
#   CALLIOPE_BASE_URL *        (Calliope content API)
#   CALLIOPE_TIMEOUT_MS / CALLIOPE_BLOG_ID (CLI default blog)
#   DATABASE_URL *             (Postgres: client configs, draft artifacts)
#   EQCE_SECRETS_KEY           (32+ random chars; encrypts per-client secrets)
#   SEARXNG_BASE_URL           (self-hosted SearXNG — see infra/searxng/)
#   LLM_PROVIDER / ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL / ANTHROPIC_MODEL
#   HOST                       (bind interface — loopback by default, EQCE-009;
#                               set 0.0.0.0 behind a reverse proxy)
#   PORT / LOG_LEVEL / EQ_EXCLUDED_BYLINES
#
# Run (note the HOST caveat — EQCE-009 loopback default):
#   docker run -p 3000:3000 --env-file .env -e HOST=0.0.0.0 <image>
# =============================================================================

# ---------- deps ----------
# Full dependency tree (build + runtime), cached independently of source:
# adding a dep rebuilds from here; touching source does not.
FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
# prisma/schema.prisma must exist before `npm ci` so @prisma/client's postinstall
# can generate the typed client (the build below type-checks against it).
COPY prisma ./prisma

RUN npm ci

# ---------- builder ----------
FROM node:22-alpine AS builder
WORKDIR /app

# Resolved node_modules from deps (cache-friendly) + build inputs + source.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

ENV NODE_ENV=production
RUN npm run build

# ---------- ui-builder ----------
# The EQ dashboard (ui/): Vite + React, built once here and shipped in the
# runner; the API serves the static output from the same port (src/ui-static.ts).
FROM node:22-alpine AS ui-builder
WORKDIR /ui

COPY ui/package.json ui/package-lock.json ./
RUN npm ci

COPY ui/index.html ui/tsconfig.json ui/vite.config.ts ./
COPY ui/src ./src
# tsc --noEmit + vite build.
RUN npm run build

# ---------- prod-deps ----------
# Runtime-only tree for the runner image. --omit=dev excludes jest, eslint,
# @nestjs/cli and their transitive deps from the published image.
FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
# `prisma` is a runtime dependency (the migrate init container runs
# `prisma migrate deploy`), and its schema must be present so the client is
# generated into this runtime tree.
COPY prisma ./prisma

RUN npm ci --omit=dev

# ---------- runner ----------
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
# No service config is baked into this image — see the header. PORT is the
# image's own listen port; everything else is injected at container start
# and can differ per environment without a rebuild.
ENV PORT=3000

# Strip the package-manager toolchain before switching users (needs root):
# nothing at runtime installs packages, and npm/corepack only contribute
# their own (frequently CVE-flagged) dependency trees to trivy findings.
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm \
           /usr/local/bin/npx \
           /usr/local/bin/corepack

# tini as PID 1: owns signal forwarding (SIGTERM from the orchestrator
# reaches the supervisor) and zombie reaping. openssl: the Prisma
# query/schema engines need libssl on Alpine.
RUN apk add --no-cache tini openssl

# Compiled output + runtime-only node_modules, owned by the unprivileged
# user shipped in the node images.
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json ./package.json
# The built EQ dashboard: the API serves it at / (UI_DIST_DIR defaults to
# <cwd>/ui/dist); without this copy the container simply boots API-only.
COPY --from=ui-builder --chown=node:node /ui/dist ./ui/dist
# Migrations ship in the image: the deploy runs
#   node node_modules/prisma/build/index.js migrate deploy
# as an init container (npm/npx are stripped above).
COPY --chown=node:node prisma ./prisma

# Single-process supervisor: the GraphQL API (dist/main.js) is the image's
# one foreground process.
COPY --chown=node:node scripts/prod-start.mjs ./scripts/prod-start.mjs

USER node

EXPOSE 3000

# tini owns PID 1 (signal forwarding + zombie reaping); the supervisor runs
# the API as its single child. No npm wrapper (stripped above) — the
# orchestrator's SIGTERM reaches the node process for clean container
# shutdowns.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "scripts/prod-start.mjs"]
