# GTA 6 regression fixtures

Golden regression inputs for the evaluation harness (`src/eval/gta-regression.spec.ts`).
Bodies are copied **verbatim** from real ship manifests (YAML frontmatter stripped,
article text untouched) — flaws included on purpose. Do not edit the prose; if a
fixture ever needs to change, replace it from the source manifest and re-verify
`documented-defects.json` against it.

## Source manifests

Ship manifests live outside the repo at `~/.eq-ce/ship/<jobId>.md`.

| Fixture | Source manifest (`jobId`) | `draftedAt` | Notes |
|---|---|---|---|
| `gta-unlock-1.md` | `6bb531f5-6453-4d82-b3cc-fdec34d616f1` | 2026-10-02T12:21Z | rewriteCount 3, eqScore 0, voiceMatch flagged |
| `gta-unlock-2.md` | `3d97924a-2250-4902-852b-f1156b8cf72e` | 2026-10-02T12:47Z | rewriteCount 0 |
| `gta-unlock-3.md` | `f0ff6e96-c008-41fa-af2b-185be4424e4f` | 2026-10-02T13:11Z | rewriteCount 0 |
| `gta-unlock-4.md` | `86c5a7d2-2d53-4b63-a2bd-b910fb36a5d4` | 2026-10-04T22:41Z | rewriteCount 3; the draft the external review's m1–m5 defects describe |

## Selection rationale

Five unlock-time ship manifests exist, and **all five have real article bodies**
(status COMPLETED): the four above plus `638f8776-f1e7-4e85-a5e4-c0e48895e47c`
(drafted 2026-10-02T15:42Z). The task called for four, so `638f8776` is excluded:
it is a same-title near-duplicate with the lowest marginal defect signal (no stock
padding phrases, no mirror constructions, tidy-closer only in mild form). The four
kept drafts span the earliest rewrites through the latest (post-review) run, which
is what the across-prompt-versions metric needs. `6bb531f5` was kept over `638f8776`
because it carries review-relevant manual defects (same-instant fallacy in the
Miami/Phoenix line, UK false balance).

The two FAILED jobs (`06063700-e9fe-4783-bbe5-f71c0ce5a225`,
`6b75e809-881c-4e8f-99ed-44c80e8991ec` — the 400-error cases) have no usable body
and are not fixtures. The price draft (`0f962a61-0756-4507-9cd8-40549adf29fc`)
was not needed since four unlock-time drafts with bodies exist; it remains
available at `~/.eq-ce/ship/` if the set is ever expanded.

## `documented-defects.json`

Keyed by fixture name; each entry is `{id, description, checker, status}`.
`status` is one of:

- `expected-caught` — the named deterministic checker flags this defect **today**;
  the spec asserts it (regression gate).
- `known-missed` — the defect is present in the body and the review classed it as
  deterministically catchable, but the named checker currently misses it (the
  spec asserts it stays missed, so a checker improvement fails the gate and forces
  this file to be upgraded to `expected-caught`). As of 2026-10: the mirror regex
  misses em-dash-boundary mirrors (d2), the 8-word shingle misses paraphrased
  hedge repetition (d3), and the closer formula misses tidy-closer/tradeoff
  final paragraphs that don't open with a listed formula (d4).
- `manual-llm` — semantic; emitted in the spec log as `NEEDS-LLM-VERIFIER`
  (the human spot-check queue the review requires). Not deterministically asserted.
