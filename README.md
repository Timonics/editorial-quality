# @timonics/eq-ce

Editorial Quality + Content Engine (EQ). EQ drafts articles in a real
writer's voice, grounded in live web research, scores them on 18+ quality
metrics against a bar calibrated from the site's own published work,
rewrites until they clear it, and writes the result into the blog as a
**draft** for an editor to review.

EQ is a Timonics service. It integrates with exactly two other services:

- **[Cerberus](https://github.com/Timonics/cerebrus)** — identity. Every
  API call carries a Cerberus JWT (verified with
  [`@timonics/auth-guard`](https://www.npmjs.com/package/@timonics/auth-guard));
  EQ itself calls Calliope as a Cerberus **app** (OAuth2 client_credentials).
- **[Calliope](https://github.com/Timonics/calliope)** — content. Writer
  corpora are read from Calliope, and finished drafts are written back to
  Calliope as articles.

It ships as three surfaces over the same domain code:

1. The **GraphQL API** (NestJS, `npm run start:dev`, `/graphql`).
2. The **dashboard** (`ui/`, React + Vite), served by the API at `/`.
3. The **`eq-ce` CLI** — operator tooling that runs pipeline steps without
   the API.

## Architecture at a glance

```
             Cerberus ──JWKS──▶ EQ API (GraphQL) ◀── dashboard / callers (Bearer JWT, org = tenant)
                 ▲                    │
                 │ client_credentials │ REST (Bearer app token, content:write)
                 └──────── EQ ────────┴──────────▶ Calliope  (authors · articles · tags · categories)
                                      │
                                      ├──▶ LLM (Anthropic Messages API, or any compatible provider)
                                      └──▶ SearXNG (self-hosted web search)
```

| Path | Responsibility |
|---|---|
| `src/auth/` | Global Cerberus guards: JWT → tenant (`org` claim) → `@Scopes` |
| `src/calliope/` | Cerberus token client + Calliope REST client |
| `src/content/` | Markdown ⇄ Calliope content blocks, blocks → HTML |
| `src/client-configs/` | Clients: one Cerberus org + one Calliope blog each, with their own LLM and Cerberus app |
| `src/persona/`, `src/writer-directory/` | A writer's voice from their own published corpus |
| `src/drafting/`, `src/seo/` | The drafting pipeline (research → draft → critique → rewrite loop) |
| `src/scoring/` | 18-metric EQ scoring, site thresholds, writer weights |
| `src/publishing/` | Write a finished draft to Calliope + read-back verification |
| `src/feedback/` | Structured editor feedback (P5) |
| `src/eq-ce/` | The CLI |

## Authentication and tenancy

- **Inbound:** every GraphQL operation needs `Authorization: Bearer <Cerberus
  JWT>`. Only `/health` and `/` are public. The tenant is the token's `org`
  claim — a token without one is refused (`authorization.org.missing`).
  Callers see and act on their own organization's clients, blogs, draft
  jobs, thresholds and calibration runs only; anything else answers "not
  configured".
- **Admin actions:** creating, changing or deleting a client
  (`setClientConfig`, `deleteClientConfig`) needs the `org:admin` scope
  (Cerberus grants it to OWNER/ADMIN members).
- **Outbound:** EQ calls Calliope as a Cerberus app. Each client can store
  its own app (`setClientConfig(cerberusApp: { appId, appSecret })`,
  secret encrypted at rest); otherwise the deployment default
  (`CERBERUS_APP_ID`/`CERBERUS_APP_SECRET`) applies. The app must belong
  to the blog's organization and be allowed **`content:write`** — Calliope's
  write routes require it.

Auth failures reach GraphQL clients as errors with `extensions.code`:
`authorization.token.invalid`, `authorization.org.missing`,
`authorization.scope.missing`.

## The drafting pipeline

`startDraftArticle` (GraphQL) and `eq-ce draft` run the same pipeline:

1. **Pre-flight gates** — the site must have a calibrated threshold
   (`calibrateSiteThreshold` / `eq-ce calibrate-threshold`); a
   persona-collapse verdict, when cached, is surfaced as a warning.
2. **Persona** — the writer's voice from their own recent PUBLISHED
   Calliope articles (18-feature style vector + description). Articles EQ
   wrote are excluded, so the persona never learns from EQ's own output.
   House/brand bylines are excluded (generic patterns +
   `EQ_EXCLUDED_BYLINES`).
3. **SERP landscape** (optional `targetQuery` / `secondaryQueries`) — what
   actually ranks for the query, measured from SearXNG results before
   drafting.
4. **Draft** — an Anthropic-format LLM runs a client-side tool loop against
   SearXNG, then critiques and revises into a structured
   `{title, excerpt, body, metadata, sources}` envelope.
5. **Voice match** — the draft against the writer's own variance.
6. **EQ score** — 18 named metrics (12 mechanical, 6 from one LLM-judge
   call) rolled into 6 category scores; 5 extra SEO-coverage metrics for
   target-query drafts.
7. **Rewrite loop** — up to 3 rewrites with specific feedback when the
   draft misses the site's bar, drifts from the writer's voice, or misses
   measured SERP subtopics; deterministic verification gates (plagiarism,
   evidence grounding, hallmarks, technical accuracy) can put the draft on
   **hold**.

The job returns immediately (`PENDING`); poll `draftStatus(jobId)` —
it exposes `currentPhase` / `phaseDetail` for live progress.

### Publishing to Calliope

`publishDraft(jobId, writerSlug, categoryId?, slug?, coverImage?, tagIds?, publish?)`
(or `eq-ce ship`) writes a `COMPLETED`, un-held job into its blog:

- The markdown body becomes Calliope content blocks; the meta description
  goes to `seo.socialDescription`; reading time is estimated.
- **DRAFT by default.** `publish: true` creates it PUBLISHED, which needs
  a complete cover image — `coverImage: { url, alt, width, height }` (a
  plain image URL; caption/credit optional). A draft can carry just the URL.
- Tags: picked `tagIds` win; otherwise the draft's tag names are matched to
  existing tags and missing ones are created.
- The article id is minted by EQ, so a retried ship returns the same
  article instead of a duplicate.
- After the write EQ reads the article back and compares title, excerpt,
  slug, content, category, tags and status; any difference is reported in
  `mismatches`, never hidden.

`publishPreview(...)` returns the exact JSON body a ship would send,
without writing anything.

## GraphQL API

| Area | Operations |
|---|---|
| Clients | `clientConfigs`, `clientConfig(clientKey)`, `setClientConfig(...)` *(org:admin)*, `deleteClientConfig(clientKey)` *(org:admin)* |
| Persona | `writerPersona(clientKey, writerSlug)` |
| Drafting | `startDraftArticle(writerSlug, site, topic, blogUuid, ...)`, `draftStatus(jobId)`, `draftJobs(...)` |
| Scoring | `startSiteThresholdCalibration(site, clientKey?)`, `thresholdCalibration(runId)`, `calibrationRuns(site?)`, `siteThreshold(site)`, `recalibrateWriterWeights(clientKey, writerSlug)`, `writerCategoryWeights(clientKey, writerSlug)` |
| Publishing | `blogCategories(clientKey)`, `blogTags(clientKey)`, `blogArticles(clientKey, ...)`, `publishPreview(...)`, `publishDraft(...)`, `shipFolderDrafts`, `shipFolderDraft(jobId)` |
| Feedback | `submitEditorFeedback(input: { clientKey, … })`, `writerFeedbackSummary(clientKey, writerSlug)` |

A writer is identified by a Calliope **author id**, or the author's name as
a slug (Calliope's rule: `"Conan O'Brien"` → `conan-obrien`).

Editor feedback and the per-writer scoring weights derived from it are kept
**per blog** (one blog = one client = one organization): the same writer
slug on two organizations' blogs never shares feedback or weights. Draft
scoring uses the weights of the blog the draft is for.

The schema is code-first; a dev boot writes it to `src/schema.gql`
(gitignored). Health: `GET /health` (liveness) and `GET /health/check`
(database, SearXNG, Calliope, Cerberus).

## Running it

```bash
npm install
docker compose up -d          # local Postgres on 127.0.0.1:5436 (see docker-compose.yml)
cp .env.example .env          # fill in Cerberus, Calliope, DATABASE_URL, LLM, SearXNG
npx prisma migrate deploy     # one baseline migration
npm run start:dev             # API (+ dashboard at / when ui/dist exists)

cd ui && npm install && npm run build   # dashboard
```

The API binds `127.0.0.1` by default (`HOST`); set `HOST=0.0.0.0` only
behind a reverse proxy. See `.env.example` for every setting; required in
production: `CERBERUS_JWKS_URL`, `CERBERUS_TOKEN_URL`, `CALLIOPE_BASE_URL`,
`DATABASE_URL`.

**SearXNG — bind loopback-only.** `infra/searxng/settings.yml` turns the
limiter off (it blocks server-to-server JSON calls), which makes a publicly
reachable instance an open proxy. Publish it as
`-p 127.0.0.1:8080:8080` (or on an internal network) and point
`SEARXNG_BASE_URL` at that.

### Provisioning a publication (e.g. WideAngle)

Once Cerberus is bootstrapped (signing key, organization, admin key — see
the Cerberus README, "First-run bootstrap"), one idempotent script wires a
publication end to end:

```bash
npm run build
CERBERUS_ADMIN_KEY=... node scripts/provision-publication.mjs \
  --org-slug <org> --client-key wideangle --blog-name WideAngle --blog-slug wideangle \
  --domain <public host> --author "<writer name>" --categories "A,B,C" \
  --contact-email <ops address> --frontend-env ../wideangle/.env.local
```

It registers EQ's Cerberus app (`content:write`, bound to the org) unless
`CERBERUS_APP_ID`/`CERBERUS_APP_SECRET` are already set, finds or creates
the Calliope blog, authors and categories, writes the app credentials and
`CALLIOPE_BLOG_ID` into `.env.local` (secrets go to files, never stdout),
runs `eq-ce client-set`, and points the frontend's
`WIDEANGLE_CALLIOPE_BASE_URL`/`WIDEANGLE_CALLIOPE_BLOG_ID` at the blog.
Re-running it reuses everything that already exists.

## CLI

```bash
npm run build && node dist/eq-ce/cli.js --help
```

The CLI runs outside any client, so it uses the deployment defaults:
`CALLIOPE_BLOG_ID` and the `CERBERUS_APP_ID`/`CERBERUS_APP_SECRET` app.

| Subcommand | What it does |
|---|---|
| `personas` | Population-wide voice-collapse check over the blog's writers |
| `draft` | Run the drafting pipeline for one writer/topic |
| `calibrate-threshold` | Derive the site's EQ threshold from its own published articles |
| `recalibrate-weights` | Per-writer category weights from editor feedback |
| `score` | Isolated EQ-scoring latency check against a saved draft |
| `ship` | Write a saved draft into Calliope (`--category`, `--slug`, `--cover-image-*`, `--tag-ids`, `--publish`, `--payload-override`) |
| `ship-folder <jobId>` | Ship a reviewed `~/.eq-ce/ship/<jobId>.md` |
| `feedback-submit` / `feedback` | Log / aggregate structured editor feedback |
| `crawl` | Crawl an external author archive into a local writer corpus |
| `logs` | List past run records |
| `client-set <key>` / `client-list` | Operator provisioning of a client (org + blog + domain + Cerberus app) straight into the DB; app secret from `$EQ_CLIENT_CERBERUS_APP_SECRET` |
| `verify`, `feedback-watch` | Stubs (exit code 4) |

Full reference: [`docs/cli-reference.md`](docs/cli-reference.md).

### Local artifacts (`~/.eq-ce/`)

- `runs/<run-id>.log` — one record per CLI invocation
- `site-thresholds/<site>.json` — calibrated EQ thresholds (shared with the API)
- `writer-weights/<blogId>/<writer>.json` — per-writer EQ category weights, per blog
- `persona-collapse/<site>.json` — cross-writer collapse verdict
- `feedback/<blogId>/<writer>/…` — editor feedback, per blog
- `ship/<jobId>.md` — per-draft ship manifests for offline review
- `corpus/<target>/<writer>.json` — crawled author corpora (`eq-ce crawl`)

## Development

```bash
npm run lint
npm test -- --maxWorkers=2
npm run build
```

CI (`.github/workflows/ci.yml`) runs lint, tests and both builds, a live
SearXNG smoke, and builds, scans, smoke-tests and (on `main`) pushes the
image to `ghcr.io/timonics/editorial-quality`. It also fails if a
former-owner integration name reappears in `src/`, `ui/src/`, `scripts/` or
`prisma/`.

## Related

- [`docs/cli-reference.md`](docs/cli-reference.md) — every CLI subcommand and flag
- [`docs/eq-ce-mechanism-a-serp-coverage.md`](docs/eq-ce-mechanism-a-serp-coverage.md) — the target-query / SERP-coverage mechanism
- Calliope `docs/API.md` — the content API EQ writes to
- Cerberus `docs/usage-flow.md` — tokens, apps and the client_credentials grant
