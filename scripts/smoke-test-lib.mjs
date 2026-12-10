// scripts/smoke-test-lib.mjs
//
// Shared analysis library for the AI-hallmarks smoke test.
// Imported by:
//   - scripts/smoke-test-no-ai-hallmarks.mjs (the real LLM caller)
//   - src/scripts/smoke-test.spec.ts (jest unit tests — Sentinel review WARN)
//
// Single source of truth for the ANALYSIS functions:
//   - findBannedPhraseHits
//   - hasMirrorConstruction
//   - paragraphStats
//   - openerInFirst80
//   - emDashDensityPer200Words
//
// A regression in any of these now fails BOTH the spec AND the production
// smoke test in lock-step — no drift possible.
//
// Sentinel review WARN: previously, scripts/smoke-test-no-ai-hallmarks.mjs
// inlined copies of these analysis functions and src/scripts/smoke-test.spec.ts
// also inlined copies. The two copies could drift silently. This file is
// the single source of truth.
//
// The constants (BANNED_PHRASES, MIRROR_CONSTRUCTION_RE, CADENCE_EM_DASH_CEILING)
// remain mirrored in the smoke test script — they're larger and shift
// independently from the analysis surface. The analysis surface is what
// matters for "did the smoke test detect what it was supposed to detect".

// Mirror of BANNED_PHRASES from src/drafting/domain/drafting-prompts.ts.
// Sentinel review: this IS a manual mirror (not a compile-time link).
// When updating the production list, update this in lock-step.
export const BANNED_PHRASES = [
  // ── Layer 1: universal filler (the original 8 — keep verbatim) ──
  "in today's rapidly evolving world",
  "it's important to note that",
  'in conclusion',
  "whether you're a beginner or an expert",
  'delve into',
  'game-changer',
  'unlock the power of',
  'in the ever-changing landscape of',

  // ── Layer 2: beat tells (padding that reads as AI at emission density) ──
  // NOTE (2026-10 restructure): normal reporting attribution ("experts
  // say", "declined to comment", etc.) was REMOVED from the production
  // list and from this mirror — the prompt's positive sourcing rule
  // replaced the ban. Keep this mirror in lock-step with the production
  // list.
  'in a stunning turn of events',
  // health / science disclaimer boilerplate
  'as we age',
  'you should consult',
  'when in doubt, consult a',
  'is not a substitute for professional',
  // lifestyle / relationships
  'the bottom line',
  'what this means for you',
  // investigative structure tell
  'a pattern emerges',
  // opinion hedging formulas
  'one might argue',
  'it could be said',
  'some would say',
  'this is to say',
  'put simply',

  // ── Layer 2g: template-paragraph tells (observed in real EQ gaming
  // drafts, external-review caught, 2026-10). Mirror of the production
  // list — update in lock-step with src/drafting/domain/drafting-prompts.ts.
  'the catch is',
  'the catch:',
  'the real story here is',
  'the real headline',
  'the framing matters',
  'the honest answer',
  'worth flagging',
  'build in some slack',
  'keeps the math tidy',
  'neither is the wrong answer',
  'conspicuously quiet',
  // Second external review of the T01 GTA 6 draft (2026-10): stock
  // rhetorical-padding openers.
  "for what it's worth",
  'a practical note',
  'the one thing worth planning around',
];

// Mirror of normalizeForCadenceMatching from src/drafting/domain/drafting-prompts.ts.
// Curly quotes (U+2018/U+2019/U+201C/U+201D) and ellipsis (U+2026) -> straight
// ASCII forms, non-breaking spaces (U+00A0) -> plain spaces, and markdown
// emphasis chars (*, _, `) removed — so "**The catch:**", "The *real*
// headline" and curly-apostrophe contractions all match the straight-quote,
// plain-text phrase list and regexes. Update in lock-step with the TS mirror.
export function normalizeForCadenceMatching(text) {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[*_`]/g, '');
}

// Mirror of MIRROR_CONSTRUCTION_RE (HARD) from src/drafting/domain/drafting-prompts.ts.
// Sentinel review CRITICAL: the previous version used \s+ for the
// inter-clause boundary and matched across \n\n paragraph breaks.
// Updated to [ \t]+ (single-line whitespace) per the production regex.
// Sentinel review WARN: extended to catch contracted forms
// ('It's not X. It's Y.', 'We're not X. We're Y.') — the highest-
// frequency mirror form in real AI output, previously missed.
// HARD = full sentence-stop boundary only ([.!?][ \t]+). Safe to fail on.
const MIRROR_CLAUSE_CHAR = String.raw`(?:(?![.!?][ \t]+[A-Z])[^!?\n])`;
/** Clause 1: capitalized subject + to-be negation (full or contracted). */
const MIRROR_FIRST_CLAUSE =
  String.raw`\b([A-Z][a-z]*)(?:[ \t][A-Z][a-z]+)?${MIRROR_CLAUSE_CHAR}{0,80}?` +
  String.raw`(?:[ \t]+(?:(?:is|are|was|were)[ \t]+not|isn't|aren't|wasn't|weren't)|'[ \t]*(?:s|re|m)[ \t]+not)[ \t]+` +
  String.raw`(${MIRROR_CLAUSE_CHAR}{1,200})`;
/** Clause 2 opener: pronoun + to-be verb (full or contracted), or "but". */
const MIRROR_SECOND_OPENER =
  String.raw`(?:(?:[Ii]t|[Tt]his|[Tt]hat|[Hh]e|[Ss]he|[Tt]hey|[Ww]e|[Ii])(?:[ \t]+(?:[Ii]s|[Aa]re|[Ww]as|[Ww]ere)(?:n't)?|'(?:s|re|m)[ \t]*|[ \t]+'(?:s|re|m))[ \t]+|but[ \t]+)`;
const MIRROR_SECOND_CLAUSE = String.raw`(${MIRROR_CLAUSE_CHAR}{1,200})[.!?]`;
export const MIRROR_CONSTRUCTION_RE = new RegExp(
  MIRROR_FIRST_CLAUSE + String.raw`[.!?][ \t]+` + MIRROR_SECOND_OPENER + MIRROR_SECOND_CLAUSE,
);

// Mirror of MIRROR_CONSTRUCTION_SOFT_RE from src/drafting/domain/drafting-prompts.ts.
// SOFT = comma-splice or em/en-dash boundary (second clause opened by a
// pronoun+verb OR a bare "but"), e.g. "isn't X — it's Y" or "not X, but Y".
// Second external review (2026-10): these shapes ALSO cover legitimate
// factual hedging ("The listing is not official, but it is consistent
// across regions."), so consumers must surface them as WARNINGS, never
// hard failures — a hard pass-bar here pushes the model to drop needed
// caveats. Update in lock-step with the TS mirror.
export const MIRROR_CONSTRUCTION_SOFT_RE = new RegExp(
  MIRROR_FIRST_CLAUSE +
    String.raw`(?:,[ \t]+|[ \t]+[\u2014\u2013-][ \t]+)` +
    MIRROR_SECOND_OPENER +
    MIRROR_SECOND_CLAUSE,
);

// Mirror of CADENCE_EM_DASH_CEILING from src/drafting/domain/drafting-prompts.ts.
// Sentinel review [NIT]: when the production ceiling changes, this mirror MUST
// be updated in lock-step. There is no compile-time link between the two.
export const CADENCE_EM_DASH_CEILING = 4;

export function findBannedPhraseHits(body) {
  // Normalize curly quotes on BOTH sides: the phrase list is straight-ASCII
  // and models emit curly apostrophes (it's / it’s) interchangeably.
  const lower = normalizeForCadenceMatching(body).toLowerCase();
  const hits = [];
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(normalizeForCadenceMatching(phrase).toLowerCase())) hits.push(phrase);
  }
  return hits;
}

export function hasMirrorConstruction(body) {
  // HARD mirror (full sentence-stop boundary). Consumers may fail on this.
  // The regex is written in straight quotes; normalize the body first so
  // curly-apostrophe contractions ("It’s not X. It’s Y.") still match.
  return MIRROR_CONSTRUCTION_RE.test(normalizeForCadenceMatching(body));
}

export function hasSoftMirrorConstruction(body) {
  // SOFT mirror (comma-splice or dash boundary). Consumers MUST surface
  // this as a warning only — legitimate factual hedging matches this shape
  // ("The listing is not official, but it is consistent across regions."),
  // and a hard fail pushes the model to drop needed caveats.
  return MIRROR_CONSTRUCTION_SOFT_RE.test(normalizeForCadenceMatching(body));
}

// Mirror of structural-tells.ts (src/drafting/domain). Detects template
// skeletons BELOW the phrase level: rhetorical-pivot paragraph openers at
// density, closer formulas on the final paragraph, boilerplate section
// headers, and repeated paragraph-opening prefixes. The banned-phrase list
// is whack-a-mole; this is the structural net underneath it.
const PIVOT_OPENER_MIN_PARAGRAPHS = 3;
const PIVOT_OPENER_RE =
  /^(?:notably|importantly|crucially|interestingly|significantly|of course|naturally|clearly|obviously|admittedly|unsurprisingly|thankfully|surely|needless to say)[,—–-]/i;
const CLOSER_FORMULA_RE =
  /^(?:ultimately|at the end of the day|all in all|in the end|when all is said and done|bottom line[,:]|the bottom line is|final thoughts?[,:]?|wrapping up[,:]?|so where does (?:this|that) leave us|the takeaway[,:]?|key takeaway[,:]?)/i;
const BOILERPLATE_HEADER_RE =
  /^(?:who it's for|what this means for you|the (?:bottom line|takeaway|catch|wrinkle|big picture)|a practical note|in (?:conclusion|summary)|final thoughts?|wrapping up|frequently asked questions|faqs?|key takeaways?|why it matters|what to watch|the (?:short |long )?answer)\b/i;
const PREFIX_WORDS = 4;
const PREFIX_MIN_PARAGRAPHS = 3;

function sliceParagraphsStructural(body) {
  return body
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((text) => {
      const header = text.match(/^#{1,6}\s+(.+)$/m);
      return {
        text,
        withoutHeader: header ? text.slice(text.indexOf('\n') + 1).trim() : text,
        headerText: header ? header[1].trim() : null,
      };
    });
}

export function checkStructuralTells(body) {
  const paragraphs = sliceParagraphsStructural(body);
  const pivotOpeners = [];
  for (const p of paragraphs.slice(1)) {
    const candidate = p.headerText ?? p.text;
    const m = candidate.match(PIVOT_OPENER_RE);
    if (m) {
      pivotOpeners.push(m[0]);
      if (pivotOpeners.length >= 5) break;
    }
  }
  const last = paragraphs[paragraphs.length - 1];
  const closerFormula = last ? CLOSER_FORMULA_RE.test(last.headerText ?? last.text) : false;
  const boilerplateHeaders = [];
  for (const p of paragraphs) {
    if (!p.headerText) continue;
    const stripped = p.headerText.replace(/[.:!?\s]+$/g, '');
    if (BOILERPLATE_HEADER_RE.test(stripped)) {
      boilerplateHeaders.push(p.headerText);
      if (boilerplateHeaders.length >= 5) break;
    }
  }
  const prefixCounts = new Map();
  for (const p of paragraphs) {
    const tokens = (p.withoutHeader || p.text).toLowerCase().match(/[a-z0-9']+/g) ?? [];
    if (tokens.length < PREFIX_WORDS) continue;
    const prefix = tokens.slice(0, PREFIX_WORDS).join(' ');
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  const repeatedPrefixes = [...prefixCounts.entries()]
    .filter(([, count]) => count >= PREFIX_MIN_PARAGRAPHS)
    .map(([prefix]) => prefix)
    .slice(0, 5);
  const pivotOpenerCount = paragraphs.slice(1).filter((p) =>
    PIVOT_OPENER_RE.test(p.headerText ?? p.text),
  ).length;
  return {
    pivotOpenerCount,
    pivotOpeners,
    closerFormula,
    boilerplateHeaders,
    repeatedPrefixes,
    passed:
      pivotOpenerCount < PIVOT_OPENER_MIN_PARAGRAPHS &&
      !closerFormula &&
      boilerplateHeaders.length === 0 &&
      repeatedPrefixes.length === 0,
  };
}

export function buildStructuralTellsWarning(result) {
  const parts = [];
  if (result.pivotOpenerCount >= PIVOT_OPENER_MIN_PARAGRAPHS) {
    const shown = result.pivotOpeners.slice(0, 3).map((p) => `"${p}"`).join('; ');
    parts.push(`${result.pivotOpenerCount} paragraphs open with a rhetorical-pivot adverb (template tell): ${shown}`);
  }
  if (result.closerFormula) {
    parts.push('the final paragraph opens with a closer formula ("Ultimately…", "The bottom line…")');
  }
  if (result.boilerplateHeaders.length > 0) {
    const shown = result.boilerplateHeaders.slice(0, 3).map((h) => `"${h}"`).join('; ');
    parts.push(`${result.boilerplateHeaders.length} boilerplate section header(s): ${shown}`);
  }
  if (result.repeatedPrefixes.length > 0) {
    const shown = result.repeatedPrefixes.slice(0, 3).map((p) => `"${p}…"`).join('; ');
    parts.push(`${result.repeatedPrefixes.length} paragraph-opening prefix(es) repeated ${PREFIX_MIN_PARAGRAPHS}+ times: ${shown}`);
  }
  if (parts.length === 0) return null;
  return `Structural tells (deterministic, report-only): ${parts.join('; ')}.`;
}

export function paragraphStats(body) {
  const paras = body.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  if (paras.length === 0) {
    return { count: 0, lengths: [], mean: 0, stddev: 0, cv: 0 };
  }
  const lengths = paras.map((p) => p.split(/\s+/).filter(Boolean).length);
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  // Population variance (denominator = n) — must match mechanical-metrics.ts's
  // `stddev()` function which uses / values.length. Sentinel review NIT:
  // using sample variance (n-1) here would diverge from production by
  // ~20% on 3-paragraph bodies, enough to cross the 0.3 pass-bar
  // boundary on identical input. Pin the denominator as the same
  // `lengths.length` used everywhere else.
  const variance = lengths.reduce((acc, l) => acc + (l - mean) ** 2, 0) / lengths.length;
  const stddev = Math.sqrt(variance);
  const cv = mean > 0 ? stddev / mean : 0;
  return { count: paras.length, lengths, mean, stddev, cv };
}

export function openerInFirst80(body) {
  const firstPara = body.split(/\n\n+/)[0] ?? '';
  return firstPara.trim().slice(0, 80).toLowerCase();
}

export function emDashDensityPer200Words(body) {
  const wordCount = body.split(/\s+/).filter(Boolean).length;
  const emDashCount = (body.match(/\u2014/g) ?? []).length;
  return wordCount > 0 ? (emDashCount / wordCount) * 200 : 0;
}
