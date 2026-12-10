# eq-ce CLI reference

The `eq-ce` CLI is the operator's way to run EQ pipeline steps without the
GraphQL API. It talks to the same services the API does — **Calliope** for
content, **Cerberus** for the app token EQ calls Calliope with — and shares
the same local state under `~/.eq-ce/`.

```bash
npm run build
node dist/eq-ce/cli.js --help          # or `npm link` once, then `eq-ce --help`
```

## Configuration

The CLI loads `.env` from the current directory (values already in the
environment win) and validates it with the same schema as the API.

The CLI always runs **outside any client**, so it uses the deployment
defaults:

| Variable | Needed by | Purpose |
|---|---|---|
| `CALLIOPE_BASE_URL` | personas, draft, calibrate-threshold, ship | Calliope v1 API |
| `CALLIOPE_BLOG_ID` | same | The blog to read from / write to (ship can override with `--blog-uuid` / `--client-key`) |
| `CERBERUS_TOKEN_URL` | same | `POST /v1/oauth/token` (client_credentials) |
| `CERBERUS_APP_ID` / `CERBERUS_APP_SECRET` | same | The Cerberus app EQ calls Calliope as — must belong to the blog's org and be allowed `content:write` |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` / `ANTHROPIC_BASE_URL` | draft, score | The LLM (any Anthropic-format provider) |
| `SEARXNG_BASE_URL` | draft | Self-hosted web search |
| `EQ_EXCLUDED_BYLINES` | personas, draft | Extra house/brand bylines to exclude from personas |

`--client-key` on `ship` needs `DATABASE_URL` (client configs live in Postgres).

## Subcommands

| Subcommand | Status | What it does |
|---|---|---|
| `personas` | implemented | Population-wide voice-collapse check across the blog's writers (P2 gate) |
| `draft` | implemented | The full drafting pipeline for one writer and topic |
| `calibrate-threshold` | implemented | Derive the site's EQ threshold from a sample of its own published articles |
| `recalibrate-weights` | implemented | Per-writer EQ category weights from accumulated editor feedback |
| `score` | implemented | Time one EQ-scoring pass on a saved draft (the "under 30 seconds" bar) |
| `ship` | implemented | Write a saved draft into Calliope, then verify by reading it back |
| `ship-folder <jobId>` | implemented | Ship a reviewed `~/.eq-ce/ship/<jobId>.md` |
| `feedback-submit` | implemented | Log one structured editor review |
| `feedback` | implemented | Aggregate a writer's editor feedback |
| `crawl` | implemented | Crawl an external author archive into a local writer corpus |
| `logs` | implemented | List past run records |
| `verify`, `feedback-watch` | stub | Exit with code 4 |

### personas

```bash
eq-ce personas --site example.com [--json]
```

Reads every author on `CALLIOPE_BLOG_ID`, keeps writers with at least 5
PUBLISHED articles (minus house/brand bylines), samples each writer's 20
most recent published articles, and checks that the writers' style vectors
are distinct enough for persona-matched drafting. A collapse exits with
code 4 and, with `--json`, prints the full diagnostic (vectors, distances).

### draft

```bash
eq-ce draft --site example.com --writer "Jane Doe" --topic "..." [--max-budget 2] [--out draft.json --json]
```

`--writer` is an author name or a Calliope author id; names are slugified
with Calliope's rule (`"Conan O'Brien"` → `conan-obrien`). The site needs a
calibrated threshold first (`calibrate-threshold`). Save the result with
`--out <file> --json` to ship it later.

### calibrate-threshold

```bash
eq-ce calibrate-threshold --site example.com
```

Scores a sample of the blog's own PUBLISHED articles and stores the overall
bar plus per-category floors in `~/.eq-ce/site-thresholds/<site>.json`
(shared with the API).

### recalibrate-weights / feedback-submit / feedback

```bash
eq-ce feedback-submit --draft-uuid <calliope-article-id> --writer jane-doe --voice-verdict pass|fail \
  [--categories sourceQuality,length] [--note "..."] [--reviewer "..."] [--blog-uuid <id>]
eq-ce feedback --writer jane-doe [--blog-uuid <id>] [--json]
eq-ce recalibrate-weights --writer jane-doe [--blog-uuid <id>]
```

Feedback and writer weights are kept **per blog** — `--blog-uuid`, else
`CALLIOPE_BLOG_ID`. The same writer slug on another blog has its own,
separate feedback and weights.

### score

```bash
eq-ce score --draft draft.json
```

### ship

```bash
eq-ce ship --draft draft.json --site example.com \
  [--category <calliope-category-id>] [--slug my-article] \
  [--cover-image-url https://… --cover-image-alt "…" --cover-image-width 1200 --cover-image-height 630 \
   --cover-image-caption "…" --cover-image-credit "…"] \
  [--tag-ids <id,id>] [--publish] [--payload-override body.json] \
  [--blog-uuid <id> | --client-key <key>]
```

- The draft file must be `COMPLETED` and carry no blocking holds.
- Writes a **DRAFT** article by default. `--publish` creates it PUBLISHED,
  which needs a complete cover image (url, alt, width, height) — refused
  before any write otherwise.
- Tags: `--tag-ids` wins; otherwise the draft's tag names are matched to
  existing tags and missing ones are created.
- `--slug` is one segment; it is normalized to Calliope's slug rules.
- `--payload-override` ships an operator-edited Calliope create-article
  body (validated first; its `status` must agree with `--publish` if both
  are given).
- After the write, the article is read back and every field compared; a
  mismatch exits with code 4.

### ship-folder

```bash
eq-ce ship-folder <jobId> [--ship-dir ~/.eq-ce/ship] [ship flags…]
```

Same gates and flags as `ship`, but the source is a reviewed markdown file.

### crawl

```bash
eq-ce crawl --author-url https://site.example/author/someone/ \
  [--max-articles 20] [--max-archive-pages 8] [--delay-ms 1500] \
  [--blog-uuid <id>] [--writer-slug <slug>] [--writer-name "…"] [--author-uuid <id>]
```

Writes `~/.eq-ce/corpus/<target>/<writer>.json`, used as a persona
fallback for an author with too few articles on the blog yet.

### logs

```bash
eq-ce logs [--limit 20] [--subcommand draft] [--json]
```

## Common flags

Registered on the pipeline subcommands:

| Flag | Notes |
|---|---|
| `--site <site>` | `example.com`, `https://example.com` or `sc-domain:example.com` |
| `--writer <writer>` | Author name or Calliope author id |
| `--topic <topic>` | Required for `draft` |
| `--draft <path>` | A saved draft JSON (required for `ship`, `score`) |
| `--max-budget <usd>` | Cost cap for the run's LLM calls |
| `--dry-run` | Print what would happen without LLM / scoring / write calls |
| `--json` | Machine-readable output |
| `--out <path>` | Write output to a file instead of stdout |
| `--workspace <path>` | Override the run-log directory |

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | CLI error (bad config, invalid input, failed call) |
| 4 | Upstream rejection (persona collapse, read-back mismatch, stub subcommand) |

## Local artifacts (`~/.eq-ce/`)

| Path | Contents |
|---|---|
| `runs/<run-id>.log` | One record per invocation (flags with secrets redacted, timings, result) |
| `site-thresholds/<site>.json` | Calibrated EQ thresholds (shared with the API) |
| `writer-weights/<blogId>/<writer>.json` | Per-writer EQ category weights, per blog |
| `persona-collapse/<site>.json` | Cross-writer collapse verdict |
| `feedback/<blogId>/<writer>/` | Editor feedback, per blog |
| `ship/<jobId>.md` | Ship manifests for offline review (`ship-folder`) |
| `corpus/<target>/<writer>.json` | Crawled author corpora |
| `cache/drafts/` | Research reuse between pipeline restarts |

## Troubleshooting

- **`Calliope access is not configured (missing: …)`** — set the variables
  it names (see Configuration).
- **`Cerberus app … was not granted content:write`** — add `content:write`
  to the app's allowed scopes in Cerberus.
- **`Cerberus refused the client_credentials grant`** — wrong app id/secret,
  or the app or its key was revoked.
- **`Calliope … failed: … (blog.forbidden)`** — the app's organization does
  not own that blog.
- **`… matches N authors on this blog`** — two authors share a slugified
  name; pass the author id with `--writer`.
- **A command exits 1 with no message** — a Nest module failed to boot with
  logging off; `src/eq-ce/cli-modules.spec.ts` covers the CLI module graphs.
