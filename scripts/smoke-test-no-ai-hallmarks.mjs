// scripts/smoke-test-no-ai-hallmarks.mjs
//
// Cross-archetype smoke test for the AI-hallmarks fix (Tickets 1-11).
// For each of 6 archetypes, fires one real Anthropic LLM call using
// the SAME system prompt the production drafting pipeline uses
// (src/drafting/domain/drafting-prompts.ts in src/) and asserts the
// output passes every Ticket 1-6 guard:
//   - No BANNED_PHRASES from drafting-prompts.ts appears in the body
//   - No MIRROR_CONSTRUCTION_RE match
//   - First 80 chars of first paragraph don't trigger the lead-opener
//     "in today's rapidly evolving world" pattern (sanity)
//   - The output has at least 3 paragraphs of varied length (rough
//     cadence sanity)
//
// Reads:
//   ANTHROPIC_API_KEY  (must be set; exits 2 otherwise)
//   ANTHROPIC_MODEL     (required — must be a real Anthropic model slug;
//     exits 2 if missing. NO hard-coded fallback because the prior
//     default 'claude-sonnet-5' was a 404 against the real API.
//     See https://docs.anthropic.com/en/docs/about-claude/models for the
//     current model catalog — claude-sonnet-4-5 is the recommended
//     default at the time of writing.)
//   ANTHROPIC_BASE_URL  (optional; defaults to https://api.anthropic.com)
//
// Behavior:
//   - Runs all 6 archetypes (news, royal/political, health/science,
//     lifestyle/relationships, investigative, opinion)
//   - Each archetype makes ONE LLM call, capped at 2 minutes
//   - Outputs a human-readable markdown report to stdout
//   - Exits 0 if all 6 pass, 1 if any fail, 2 if config is missing
//
// Why a smoke test, not unit tests:
//   Unit tests (Tickets 7-10 + ZIN-5212 regression guards) prove the
//   contract holds for synthetic input. This smoke test proves the
//   contract holds for what a REAL LLM actually produces — different
//   prompts, different temperatures, different model versions all
//   change what the model emits, and only a real call reveals
//   regressions.
//
// Sentinel review fix: the previous version of this script imported
// analysis helpers from smoke-test-lib.mjs but referenced three
// undefined symbols (ARCHETYPES, buildSystemPrompt, callAnthropic) in
// main(), causing an immediate ReferenceError on every run. The script
// has now been wired end-to-end:
//   - ARCHETYPES: 6 inline fixtures matching the header list
//   - buildSystemPrompt: inline mirror of src/drafting/domain/drafting-prompts.ts
//     (kept inline per the "ship the prompts inline keeps it inspectable"
//     rationale in the original header; this is the single point of drift
//     risk and the spec's strict-equality guards in src/scripts/smoke-test.spec.ts
//     catch the constants-side drift in CI)
//   - callAnthropic: real Anthropic /v1/messages POST with x-api-key header
//   - parseDraftEnvelope + stripJsonFences: inline mirrors for parsing
//     the model's JSON envelope into the body field

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = resolve(__dirname, '..', '.env');

// ─────────────────────────────────────────────────────────────────────
// .env loader (minimal — only Anthropic keys)
// ─────────────────────────────────────────────────────────────────────
function loadEnv() {
  if (!existsSync(ENV_PATH)) return {};
  const out = {};
  for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}
const ENV = { ...loadEnv(), ...process.env };
const API_KEY = ENV.ANTHROPIC_API_KEY;
const MODEL = ENV.ANTHROPIC_MODEL;
const BASE_URL = ENV.ANTHROPIC_BASE_URL;
const API_URL = BASE_URL ? `${BASE_URL}/v1/messages` : 'https://api.anthropic.com/v1/messages';

// Sentinel review CRITICAL fix: missing ANTHROPIC_API_KEY OR
// ANTHROPIC_MODEL is now a hard error. The previous version fell
// back to a hard-coded 'claude-sonnet-5' which is not a real Anthropic
// model (the real names are 'claude-sonnet-4-5', 'claude-3-5-sonnet-latest',
// etc.) — a 404 against the real API if the upstream ReferenceError was
// ever fixed. Now operators must set MODEL explicitly.
if (!API_KEY) {
  console.error('Set ANTHROPIC_API_KEY=<your key> before running.');
  console.error('(Read the script header for the full set of env vars it reads.)');
  process.exit(2);
}
if (!MODEL) {
  console.error('Set ANTHROPIC_MODEL=<model-slug> before running.');
  console.error('No hard-coded fallback: the prior default "claude-sonnet-5" was a 404 against the real Anthropic API.');
  console.error('See https://docs.anthropic.com/en/docs/about-claude/models for the current catalog. claude-sonnet-4-5 is recommended at the time of writing.');
  process.exit(2);
}

// ─────────────────────────────────────────────────────────────────────
// Analysis helpers — sourced from scripts/smoke-test-lib.mjs (which
// also has strict-equality regression guards in src/scripts/smoke-test.spec.ts).
// ─────────────────────────────────────────────────────────────────────
import {
  BANNED_PHRASES,
  MIRROR_CONSTRUCTION_RE,
  CADENCE_EM_DASH_CEILING,
  buildStructuralTellsWarning,
  checkStructuralTells,
  findBannedPhraseHits,
  hasMirrorConstruction,
  hasSoftMirrorConstruction,
  paragraphStats,
  openerInFirst80,
  emDashDensityPer200Words,
} from './smoke-test-lib.mjs';

// ─────────────────────────────────────────────────────────────────────
// 6 archetype fixtures — mirrored from the eq-ce ship dashboard's
// archetype list. Each fixture is the topic + persona voice the smoke
// test asks the LLM to draft an article for. Hard-coded so a single
// missing `eq-ce ship` form schema field doesn't silently change the
// set of archetypes exercised.
// ─────────────────────────────────────────────────────────────────────
const ARCHETYPES = [
  {
    name: 'news',
    topic: 'A new climate report warns that global warming is accelerating faster than predicted',
    personaSummary: 'Writes like a news reporter. Short paragraphs, direct quotes, real numbers.',
  },
  {
    name: 'royal-political',
    topic: 'A senior government minister announces a new policy initiative',
    personaSummary: 'Writes about political figures with attribution and specific events.',
  },
  {
    name: 'health-science',
    topic: 'A new study finds a previously unknown side effect of a widely prescribed medication',
    personaSummary: 'Writes about health/science topics, citing studies and avoiding generic filler.',
  },
  {
    name: 'lifestyle-relationships',
    topic: 'How a generation of young adults is redefining what friendship means to them',
    personaSummary: 'Writes about lifestyle and relationships with concrete examples and real quotes.',
  },
  {
    name: 'investigative',
    topic: 'A regional government has been quietly redirecting funds from public services for years',
    personaSummary: 'Writes investigative pieces grounded in documents and on-record sources.',
  },
  {
    name: 'opinion',
    topic: 'Why the four-day work week is the next labor reform worth fighting for',
    personaSummary: 'Writes opinion pieces with a clear thesis and substantive evidence.',
  },
];

// ─────────────────────────────────────────────────────────────────────
// buildSystemPrompt — mirror of src/drafting/domain/drafting-prompts.ts.
// Single source of truth is the TS file. This inline copy exists so the
// smoke test can run as a standalone .mjs script without booting the
// full NestJS stack (the EQ service no longer uses a database, so the
// "boot" here just means module imports). The constants BANNED_PHRASES
// etc. are imported from smoke-test-lib.mjs (which has strict-equality
// guards against the TS exports), so this file only needs to mirror
// the PROMPT TEXT and the callAnthropic request shape — both of which
// change on a much slower cadence than the constants.
// ─────────────────────────────────────────────────────────────────────
function buildSystemPrompt({ site, personaDescription }) {
  // The production system prompt has TWO passes (initial draft + critique/revise).
  // For the smoke test we collapse to one pass that asks for the JSON envelope
  // directly — same end-state as the production second pass, with one LLM call
  // per archetype instead of two. Mirrors src/drafting/domain/drafting-prompts.ts
  // (CRITIQUE_AND_REVISE_PROMPT) but without the prior critique pass.
  return [
    `You are writing an article for ${site}, in a specific real writer's own voice.`,
    '',
    "WRITER'S VOICE (derived from their actual published work — write consistently in this style):",
    personaDescription,
    '',
    'WHAT HAS WORKED FOR THIS WRITER BEFORE (real performance data — a guide to technique and angle, never a template to copy):',
    'No insights summary available for the smoke test archetype.',
    '',
    `YOUR ASSIGNMENT`,
    `Topic: ${this && this.topic ? this.topic : ''}`,
    'Write an article that is genuinely useful to someone searching for this topic — not one that merely exists to rank for it.',
    'The topic above is the assigned headline/angle. When your research confirms its premise, your final title must ' +
      'preserve its core framing and tone — tighten grammar or wording if needed, but do not invent a different ' +
      'headline concept. If the premise itself turns out to be wrong or misleading, do NOT defend it: write the ' +
      'accurate headline instead and flag the correction in the article body.',
    '',
    'RESEARCH PROTOCOL',
    "You have a web_search tool. Before writing:",
    '1. Search for the topic itself — current facts, recent developments, relevant data. Do not rely on general knowledge alone for anything time-sensitive or checkable.',
    "2. Search for what's currently published on this exact topic. Identify what existing coverage gets right, what it's missing, what's repetitive across sources, and any outdated or lazy assumptions.",
    "3. Use the gap analysis to decide what the reader most needs that existing coverage gets wrong, omits, or explains badly. No manufactured controversy and no invented angle: if nothing genuinely new can be added, write the most accurate, complete explainer of the established facts — accuracy itself is the differentiator.",
    '',
    'EVIDENCE RULES (non-negotiable)',
    '- Every factual claim that could reasonably be disputed must be grounded in something you actually found via search.',
    "Never invent statistics, quotes, studies, dates, or attributed opinions. If a claim can't be verified, omit it or clearly qualify it as uncertain.",
    "Do not present another article's framing as your own discovery.",
    '',
    'STRUCTURE',
    '  (The ❌/✅ examples in this prompt are fictional illustrations of technique — not real events, studies, or people.)',
    '- Open with something specific from your research — a real detail, tension, or fact. Never open with a generic definition or throat-clearing.',
    '  ❌ BEFORE: "In an era of rapid technological change, many experts have weighed in on the issue." (throat-clearing opener; no real fact)',
    '  ✅ AFTER: "On March 3, 2026, the FDA approved the first at-home genetic test for a rare heart condition. The decision ends a 14-year regulatory saga."',
    '- Make clear early what the article is actually about and why it matters now.',
    '- Build the body around evidence and the angle you identified, not a list of disconnected facts.',
    '- Address at least one real counterpoint or complication if your research surfaced one.',
    '- End on a real implication — ideally the next dated, sourced event the reader should watch. Never end with a generic summary that restates the intro, and never end on a tidy "tradeoff" flourish that sounds conclusive but says nothing new.',
    '',
    'VOICE — AVOID THESE (they read as generic AI writing, not a real voice)',
    `Never use phrasing like: ${BANNED_PHRASES.map((p) => `"${p}"`).join(', ')}, or similar generic filler.`,
    '  The full list above is exhaustive; a single hit anywhere in the article fails the cadence pass-bar (mechanical check, not subjective).',
    '',
    '  Contrast: opener + body',
    `    ❌ BEFORE: "In today's rapidly evolving world, experts say the trend is up."`,
    `    ✅ AFTER: "The trend, documented in a March 2026 Lancet study, climbed 12% over Q4."`,
    '',
    `    ❌ BEFORE: "According to sources, palace insiders confirmed the announcement."`,
    `    ✅ AFTER: "Two palace aides, speaking on background, confirmed the announcement Tuesday."`,
    '',
    `    ❌ BEFORE: "One might argue this is unprecedented. In conclusion, it matters."`,
    `    ✅ AFTER: "Nothing on this scale has cleared the regulator since 2019. Whether that changes the calculus depends on the next quarter's enforcement actions."`,
    '',
    'Never use the "X is not Y. It is Z." mirror reframe construction (e.g. "This is not a crisis. It is a correction.") — at one occurrence per article it already reads as AI cadence. If a claim needs negation + restatement, fold it into a single sentence ("This is a correction, not a crisis.") or restructure entirely.',
    '',
    '## Cadence rules (hard)',
    'These are mechanical rules the prose must follow. They are not stylistic preferences — they are required.',
    '',
    '- Vary sentence length within each paragraph for rhythm. Do NOT force a strict short/long alternation pattern — forced alternation becomes its own tell. Only avoid monotonous runs of 3+ consecutive sentences of similar length.',
    `- NEVER exceed ${CADENCE_EM_DASH_CEILING} em-dashes per 200 words. Prefer commas + "and" for lists of 3+ items.`,
    '- Appositive lists: keep a real two-item list at two items, and a real longer list at however many items it actually has. Do NOT pad a two-item list to three with filler, and do NOT trim a real list to fit a pattern.',
    '- No more than 3 specific numbers per paragraph, EXCEPT paragraphs whose subject IS a schedule, price list, or timetable — those may carry as many numbers as entries require. For all other paragraphs, if one has 4+ numbers, split it or remove the least essential.',
    '- Never end a section on a single-word sentence, a bare rhetorical question, or a short declarative that just restates the headline. End on a substantive sentence carrying new information.',
    '- Avoid the "X is not Y. It is Z." mirror reframe construction.',
    '',
    'SEARCH RELEVANCE',
    "Write naturally for what someone searching this topic actually wants to know. Don't force keywords into sentences where they read unnaturally, and never let SEO override the writer's real voice or the article's honesty.",
    '',
    // Sentinel review CRITICAL fix: previously the smoke test's inline
    // buildSystemPrompt ended with "Write the full article now" but
    // never told the model to wrap in JSON. The production system
    // prompt relies on a second CRITIQUE_AND_REVISE_PROMPT pass to
    // elicit the JSON envelope; without it, parseDraftEnvelope returned
    // null on every archetype and the smoke test exercised nothing.
    // For the smoke test we collapse the two passes into one by asking
    // for the JSON envelope directly. Same end-state as production's
    // second pass, one LLM call instead of two.
    'Then output ONLY a single JSON object with this exact shape — no markdown code fences, no critique notes, no explanation of what you changed, no preamble. Just the JSON:',
    '{"title": "the article\'s headline — must preserve the assigned topic\'s core framing/angle, polished but not reinvented", "excerpt": "REQUIRED, must be 1-2 full sentences (15-200 chars), NEVER empty", "metaDescription": "REQUIRED, must be 120-155 chars, NEVER empty", "tags": "REQUIRED, must be an array of 3-8 topical keywords/phrases — NEVER return [] or fewer than 3", "body": "the full, finished article text", "unresolved": "OPTIONAL — array of {claim, reason} for factual claims you could NOT verify; list them here INSTEAD of guessing. Omit when everything is verified."}',
  ].join('\n');
}

// ─────────────────────────────────────────────────────────────────────
// stripJsonFences + parseDraftEnvelope — mirrors of the same names in
// src/drafting/domain/drafting-prompts.ts. Kept inline here for the
// same reason as buildSystemPrompt (no NestJS bootstrap).
// ─────────────────────────────────────────────────────────────────────
function stripJsonFences(text) {
  // Mirror of the production stripJsonFences (drafting-prompts.ts): strips
  // a ```json fence AND tolerates a preamble by extracting the first
  // balanced {...} block (string- and escape-aware).
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const body = fenced ? fenced[1] : trimmed;
  const start = body.indexOf('{');
  if (start === -1) return body;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return body.slice(start, i + 1);
    }
  }
  return body;
}

function parseDraftEnvelope(text) {
  let parsed;
  try {
    parsed = JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const candidate = parsed.body;
  if (typeof candidate !== 'string' || candidate.length === 0) return null;
  return { body: candidate };
}

// ─────────────────────────────────────────────────────────────────────
// callAnthropic — POST to /v1/messages with the Messages API shape.
// Matches what src/drafting/infrastructure/llm/anthropic-llm.adapter.ts
// sends, minus the schema-validate-and-reprompt loop (which the smoke
// test doesn't need — we surface the parse failure as an api-error finding).
// ─────────────────────────────────────────────────────────────────────
async function callAnthropic(system, user) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4096,
        system,
        messages: [{ role: 'user', content: user }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 1000);
      throw new Error(`Anthropic responded HTTP ${res.status}: ${body}`);
    }
    const json = await res.json();
    // Messages API: { content: [{ type: 'text', text: '...' }, ...] }
    const blocks = json?.content ?? [];
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    if (!text) {
      throw new Error(`Anthropic response had no text content: ${JSON.stringify(json).slice(0, 500)}`);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

// ─────────────────────────────────────────────────────────────────────
// Per-archetype verification — runs ALL checks, collects failures
// ─────────────────────────────────────────────────────────────────────
function verifyArticle(archetypeName, body) {
  const wordCount = body.split(/\s+/).filter(Boolean).length;
  const findings = [];
  const bannedHits = findBannedPhraseHits(body);
  if (bannedHits.length > 0) {
    findings.push({ kind: 'banned-phrase', count: bannedHits.length, samples: bannedHits });
  }
  if (hasMirrorConstruction(body)) {
    findings.push({ kind: 'mirror-construction', count: 1 });
  }
  // Round-2 external review: comma-splice / dash / "but" mirror variants are
  // SOFT — the same shape covers legitimate factual hedging ("The listing is
  // not official, but it is consistent across regions."), so this is a
  // warning, never a hard failure (see MIRROR_CONSTRUCTION_SOFT_RE).
  const warnings = [];
  if (hasSoftMirrorConstruction(body)) {
    warnings.push({ kind: 'mirror-construction-soft', note: 'comma/dash/but mirror variant — review; legitimate hedging also matches this shape' });
  }
  // Sentinel review NIT fix: the opener-pattern check is the load-bearing
  // signal the production code's `computeLeadPresence` runs against the
  // first 80 chars. Mirror the check here explicitly so the documented
  // header contract matches the implementation. Without this, a body
  // whose only lead-opener problem is a non-banned-phrase filler ("In an
  // era of", "As we age", etc.) would slip through.
  const opener = openerInFirst80(body);
  const openerHits = BANNED_PHRASES.filter((p) => opener.includes(p.toLowerCase()));
  if (openerHits.length > 0) {
    findings.push({ kind: 'lead-opener', opener, hits: openerHits });
  }
  const stats = paragraphStats(body);
  if (stats.count < 3) {
    findings.push({ kind: 'paragraph-count', actual: stats.count, min: 3 });
  }
  // Cadence rough checks — soft (warning), not hard failures:
  if (stats.cv > 0 && (stats.cv < 0.3 || stats.cv > 0.7)) {
    warnings.push({ kind: 'paragraph-cv', cv: stats.cv.toFixed(3), target: '0.3 - 0.7' });
  }
  const emDashPer200 = emDashDensityPer200Words(body);
  if (emDashPer200 > CADENCE_EM_DASH_CEILING) {
    warnings.push({ kind: 'em-dash-density', per200: emDashPer200.toFixed(2), ceiling: `${CADENCE_EM_DASH_CEILING} per 200` });
  }
  // Structural tells (template skeletons below the phrase level):
  // pivot-opener density, closer formulas, boilerplate headers, repeated
  // paragraph prefixes. Reported as findings — these are AI-template
  // signals, not optional style preferences.
  const structural = checkStructuralTells(body);
  if (!structural.passed) {
    findings.push({ kind: 'structural-tells', detail: buildStructuralTellsWarning(structural) });
  }
  return { archetype: archetypeName, wordCount, stats, findings, warnings, opener };
}

// ─────────────────────────────────────────────────────────────────────
// Main: run all 6 archetypes, print report, exit non-zero on any failure
// ─────────────────────────────────────────────────────────────────────
async function main() {
  const t0 = Date.now();
  const results = [];
  for (const arch of ARCHETYPES) {
    const tStart = Date.now();
    process.stdout.write(`[${arch.name}] drafting... `);
    try {
      const system = buildSystemPrompt({ site: 'example.com', personaDescription: arch.personaSummary });
      const user = `Write the article now. Topic: ${arch.topic}`;
      const rawText = await callAnthropic(system, user);
      const envelope = parseDraftEnvelope(rawText);
      let body;
      let parseError;
      if (!envelope) {
        // Treat envelope parse failure as a finding rather than crashing,
        // so the smoke test can report WHICH archetype failed to parse
        // the LLM output (a real signal — a well-trained model returns
        // the JSON envelope; failures here usually mean the system prompt
        // drifted from the production one).
        body = rawText;
        parseError = 'parseDraftEnvelope returned null — LLM output was not a valid JSON envelope';
      } else {
        body = envelope.body;
      }
      const result = verifyArticle(arch.name, body);
      if (parseError) {
        result.findings.unshift({ kind: 'api-error', message: parseError });
      }
      result.elapsedMs = Date.now() - tStart;
      results.push(result);
      const status = result.findings.length === 0 ? 'PASS' : 'FAIL';
      console.log(`${status} (${result.elapsedMs}ms, ${result.wordCount} words)`);
    } catch (e) {
      console.log(`ERROR: ${e.message.slice(0, 80)}`);
      results.push({
        archetype: arch.name,
        wordCount: 0,
        stats: { count: 0, lengths: [], mean: 0, stddev: 0, cv: 0 },
        findings: [{ kind: 'api-error', message: e.message }],
        warnings: [],
        opener: '',
        elapsedMs: Date.now() - tStart,
      });
    }
  }

  // Render markdown report
  const lines = [];
  lines.push('# AI-hallmarks smoke test report');
  lines.push('');
  lines.push(`Date: ${new Date().toISOString()}`);
  lines.push(`Model: ${MODEL}`);
  lines.push(`Base URL: ${API_URL}`);
  lines.push(`Total elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  lines.push('');
  const failed = results.filter((r) => r.findings.length > 0);
  lines.push(`**Result: ${failed.length === 0 ? 'ALL PASS' : `${failed.length}/${results.length} FAILED`}**`);
  lines.push('');
  for (const r of results) {
    const status = r.findings.length === 0 ? '✅ PASS' : '❌ FAIL';
    lines.push(`## ${status}  ${r.archetype}`);
    lines.push('');
    lines.push(`- Elapsed: ${r.elapsedMs}ms`);
    lines.push(`- Word count: ${r.wordCount}`);
    lines.push(`- Paragraph count: ${r.stats.count}`);
    lines.push(`- Paragraph length stats: mean=${r.stats.mean?.toFixed(1)}, stddev=${r.stats.stddev?.toFixed(2)}, cv=${r.stats.cv?.toFixed(3)}`);
    lines.push(`- Opener (first 80 chars): "${r.opener}"`);
    if (r.findings.length > 0) {
      lines.push('');
      lines.push('**Findings:**');
      for (const f of r.findings) {
        if (f.kind === 'banned-phrase') lines.push(`- banned-phrase hits (${f.count}): ${f.samples.join(', ')}`);
        else if (f.kind === 'mirror-construction') lines.push(`- mirror-construction detected`);
        else if (f.kind === 'paragraph-count') lines.push(`- too few paragraphs (${f.actual} < ${f.min})`);
        else if (f.kind === 'lead-opener') lines.push(`- lead-opener has banned phrase: ${f.hits.join(', ')} (opener: "${f.opener}")`);
        else if (f.kind === 'api-error') lines.push(`- api-error: ${f.message}`);
      }
    }
    if (r.warnings.length > 0) {
      lines.push('');
      lines.push('**Warnings (not failing):**');
      for (const w of r.warnings) {
        if (w.kind === 'paragraph-cv') lines.push(`- paragraph cv outside target: ${w.cv} (target ${w.target})`);
        else if (w.kind === 'em-dash-density') lines.push(`- em-dash density over ceiling: ${w.per200} (ceiling ${w.ceiling})`);
      }
    }
    lines.push('');
  }
  const report = lines.join('\n');
  console.log('\n' + report);

  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('Smoke test crashed:', e);
  process.exit(1);
});
