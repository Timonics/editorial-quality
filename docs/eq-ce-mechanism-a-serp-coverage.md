# Mechanism A — keyword → SERP → deterministic coverage scoring

Date: 2026-10-09 (A2 multi-keyword added 2026-10-10)
Branch: `feat/seo-serp-ranking-pipeline` (A2 implemented on `feat/persona-hardening`)

## What this is

The first ranking mechanism: making "will this article rank" a **measured,
evidence-backed signal** instead of a hope. When an operator attaches a
`targetQuery` to a draft job, the pipeline measures what actually ranks for
that query, injects that evidence into drafting, and scores the finished
draft deterministically against both the query and the live SERP.

## Pipeline stages

1. **Input** — optional `targetQuery` on `startDraftArticle` (GraphQL),
   `DraftArticleUseCase.start/runAndWait`, echoed on `DraftJob.targetQuery`.
   Everything is optional end-to-end: no query = byte-identical pre-Mechanism-A
   behavior (the prompt's legacy SEARCH RELEVANCE line, no extra metrics).

2. **SERP landscape** (`src/seo/domain/serp-landscape.ts`) — SearXNG top-5 for
   the query, each page fetched (snippet fallback on failure), H2/H3 headings
   mechanically extracted and ranked by cross-result frequency into:
   - `subtopics` — the consensus section topics ranking pages carry (cap 12)
   - `entities` — capitalized 2-3-word n-grams recurring across results (cap 10)
   Cached per job as artifact `serpLandscape` (createdAt wrapper for the disk
   TTL). The builder (`SerpLandscapeBuilder`) NEVER throws: any failure
   degrades to "no landscape" (query-only metrics), never a failed draft.

3. **Prompt** (`buildSerpBlock` in drafting-prompts.ts) — TARGET QUERY + SERP
   LANDSCAPE block: the query, placement instruction (title / first 100 words /
   section headings), the measured subtopic + entity lists. The anti-stuffing
   rule is kept in every arm.

4. **Coverage metrics** (`src/scoring/domain/seo-metrics.ts`) — all
   mechanical, SEO category, present only when `options.seo` is supplied:
   | metric | what it measures |
   |---|---|
   | `query_in_title` | exact phrase or all content terms in the title (0/100) |
   | `query_in_lead` | exact phrase in first 100 words (0/100) |
   | `query_heading_coverage` | fraction of query content terms in draft H2/H3s |
   | `query_density` | phrase occurrences / 100 words, band [0.3, 1.5], stuffing cliff at 3 |
   | `serp_subtopic_coverage` | fraction of measured SERP subtopics covered — the headline evidence metric |

   `serp_subtopic_coverage` is OMITTED (not zeroed) when there is no
   landscape — "no evidence" and "covered nothing" must stay distinguishable.

5. **Rewrite loop** — `seoShort` (coverage < `SEO_COVERAGE_FLOOR` = 60) rides
   the quality budget like `linksShort`. Feedback names the missing subtopics
   verbatim (`buildSeoCoverageFeedback`).

6. **Feedback recalibration** — `seo` is now the 8th editor-feedback category
   and maps 1:1 to the SEO metric category, so per-writer recalibration can
   move SEO weight from editor judgment.

## Mechanism A2 — multi-keyword support (2026-10-10)

One article can sensibly target a primary keyword plus a handful of
supporting (long-tail) keywords. A2 adds them without disturbing the
single-keyword path:

- **Input** — additive, backwards-compatible `secondaryQueries: [String]`
  arg on `startDraftArticle` (GraphQL) and `start/runAndWait`, echoed on
  `DraftJob.secondaryQueries`. Omitting it (or the whole `targetQuery`)
  is byte-identical to pre-A2. Secondaries without a primary are ignored
  (placement real estate belongs to the primary alone).
- **Normalization** — one pass (`normalizeSecondaryQueries`): trimmed,
  case-insensitive dedupe, primary dropped, capped at
  `MAX_SECONDARY_QUERIES = 5`. The normalized list is what the job
  record, the builder, the prompt, and the metrics all see.
- **Landscape** — each secondary gets its own best-effort SERP
  measurement (per-query try/catch: a failed secondary drops that
  secondary only, never the draft). `mergeSerpLandscapes` forms the
  rank-preserving union: primary subtopics/entities keep their measured
  order, secondary-only items join in their own order, both re-capped at
  the standard limits. Results stay the PRIMARY's pages — secondaries
  contribute subtopics/entities only.
- **Prompt** — one extra line under TARGET QUERY: "Also cover these
  supporting queries where they genuinely fit", under the same
  anti-stuffing rule.
- **Placement stays primary-only** — the title, the first 100 words, and
  density scoring remain exclusive to the primary query. Secondaries are
  worked in where they genuinely fit.
- **Metrics** — `query_heading_coverage` generalizes to the union of all
  keywords' content terms (identical for single-keyword jobs). New
  metric `secondary_keyword_coverage` (0-100): fraction of secondaries
  whose content terms all appear in the body (presence, not placement —
  deliberately looser than the primary's exact-phrase checks). Omitted
  when the job has no secondaries, same honesty rule as
  `serp_subtopic_coverage`.
- **Rewrite loop** — missing secondaries are named verbatim in the SEO
  COVERAGE feedback block, so a rewrite knows exactly which supporting
  keywords to work in.

## Constants (all provisional, recalibrate with real data)

`SERP_TOP_N=5`, `SERP_MAX_SUBTOPICS=12`, `SERP_MAX_ENTITIES=10`,
`SEO_COVERAGE_FLOOR=60`, `QUERY_LEAD_WORD_COUNT=100`,
`MAX_SECONDARY_QUERIES=5`,
`query_density` band `{hardFloor:0, targetMin:0.3, targetMax:1.5, hardCeiling:3}`.

## Honest caveat

Coverage against the live SERP is **necessary, not sufficient**, for ranking.
Position also depends on domain authority, backlinks, and freshness signals
outside this system's control. What this mechanism guarantees is that every
target-query draft is measured against the same real data search engines rank
it on, and that "good" is defined by evidence rather than the model's
self-assessment. Post-publication GSC outcome correlation (mechanism B) is
the planned calibration loop for the constants above.
