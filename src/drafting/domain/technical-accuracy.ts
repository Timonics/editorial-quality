/**
 * Technical accuracy gate — the deterministic layer behind the
 * Headline Bulletin "Accuracy & Practical Instructions Standard".
 *
 * Why this exists: the live failure pattern (Windows 11 24H2 article,
 * 2026-10) — headline fact right, settings path wrong, no confirm step,
 * "Windows Update is the only route" — was slipping through the brief
 * compliance checker, which only diffs dates/prices/quoted phrases. The
 * model received a long policy text but no deterministic layer turned it
 * into a warning or a hold, so the same class of bug shipped again.
 *
 * This module implements the load-bearing deterministic checks from the
 * markdown, in addition to the gate-instruction text the prompt already
 * passes to the LLM. Both the prompt text and the checker consume the
 * same policy; together they cover the cases the operator was catching
 * by hand.
 *
 * What the deterministic layer checks:
 *   - ABSOLUTE LANGUAGE in procedure claims: sentences that contain a
 *     procedure cue (click, go to, open, install, settings, update, etc.)
 *     AND one of the listed absolute words ("only", "all", "must",
 *     "guaranteed", "available now", "will arrive", "fixes the issue").
 *     Plain-English uses of "only" (e.g. "only the US model") are
 *     excluded by the procedure-cue predicate.
 *   - HOW-TO SEQUENCE COMPLETENESS: every numbered or headed how-to
 *     section must include a Confirm step (verifies success) and an
 *     "if unavailable" fallback. Missing either is a flag.
 *   - HOW-TO PREREQUISITES (reader-action standard): every how-to section
 *     must state what it applies to — a device/OS/version, an eligibility
 *     or scope line, or a "requires" signal anywhere in the section. A
 *     procedure that never says who or what it applies to flags.
 *   - TIME-DECAY PHRASES (reader-action standard): relative date framings
 *     ("as of mid-October", "last week", "earlier this month", "six weeks
 *     away") age badly and the prompt already bans them; this scan makes
 *     the ban checkable on the shipped body. Absolute dates never flag.
 *
 * What it deliberately does NOT check (the LLM is the right layer for
 * these, and a false-positive-prone regex would do more harm than good):
 *   - Source-citation presence per claim (Rule 1). The brief
 *     compliance checker already diffs the outbound-link host set;
 *     asking the same of every in-body claim is a different problem.
 *   - US/UK regional verification (Rule 3.5) and whether a date/deadline
 *     applies to all users vs. one edition/programme/region. No reliable
 *     signal — the model's job, per the reader-action instruction.
 *   - Future predictions presented as facts. Hedging-vs-prediction is a
 *     judgment call; the claim verifier (report-only) is the layer.
 *   - The 8-item pre-output checklist (Rule 5). That's a human check.
 *
 * Enforcement (same pattern as the AI-hallmark gate): failures feed the
 * rewrite loop as numbered feedback items (buildTechnicalAccuracyFeedback)
 * with a dedicated repair budget; a body that still fails after the budget
 * exhausts completes with a warning plus a 'technical-accuracy-fail' hold
 * (ship-blocking-holds.ts). Burn-in rationale as with hallmarks: a
 * report-only warning alone was being ignored, and review kept flagging
 * shipped drafts whose procedure sentences still carried absolute
 * language.
 */

const PROCEDURE_CUES = [
  'click', 'go to', 'open', 'install', 'uninstall', 'update', 'upgrade',
  'navigate', 'launch', 'press', 'tap', 'select', 'enable', 'disable',
  'configure', 'set up', 'reset', 'restart', 'reboot', 'verify', 'check',
  'sign in', 'log in', 'sign out', 'download', 'upload', 'sync', 'back up',
  'restore', 'delete', 'remove', 'add', 'create', 'edit', 'change', 'switch',
];

/**
 * The exact absolute-language vocabulary the markdown's Rule 3 names.
 * Single words; matches are case-insensitive, word-boundary.
 */
const ABSOLUTE_WORDS = [
  'only', 'all', 'must', 'guaranteed', 'available now', 'will arrive',
  'fixes the issue',
];

/**
 * Phrasing that signals the LLM is being told to apply the
 * "Accuracy & Practical Instructions Standard" (the markdown the
 * Headline Bulletin team authored). The constant is exported so
 * the prompt-builder can drop it into the system prompt verbatim —
 * the model sees it, and the deterministic layer in
 * `checkTechnicalAccuracy` runs against the resulting body.
 *
 * Source: the live brief the operator pasted into the team channel.
 * The text intentionally mirrors the markdown wording so a
 * reviewer can grep the LLM's output back to the policy.
 */
export const TECHNICAL_ACCURACY_GATE_INSTRUCTION = `Technical accuracy gate: Before generating any article with instructions, release dates, device compatibility or support deadlines, verify each factual and procedural claim using the current, topic-specific official source. Never assume that a related help page proves a settings path. For every how-to sequence, include the audience/prerequisites, exact steps, expected result, success check and a safe "if unavailable" path. Distinguish confirmed facts from reports, expected dates and phased availability. Do not claim that a method is the "only" route, promise a fix or recommend bypassing official safeguards unless authoritative evidence explicitly supports it. If a critical instruction cannot be verified, omit it and flag the draft NEEDS EDITOR REVIEW. Write the reader-facing article in clear, concise language; keep verification notes out of the published body.`;

/**
 * Companion instruction for the operator's "final reader-action
 * verification" standard: before publish-ready, every recommended action
 * must state its device/version/region/eligibility prerequisites, the
 * exact official steps, a success check and an if-unavailable path; each
 * cited source must explicitly support the claim beside it; dates and
 * deadlines must be scoped to who they apply to; and time-relative or
 * quickly-outdated framings must be replaced with absolute ones. Like the
 * gate instruction above, exported so the prompt-builder can drop it into
 * the system prompt verbatim; the deterministic layer below enforces the
 * mechanically checkable clauses (prerequisites + time-decay), while the
 * source-support and date-scoping clauses stay with the LLM (see the
 * module header for why).
 */
export const READER_ACTION_GATE_INSTRUCTION = `Reader-action verification: Before marking an article publish-ready, perform a final reader-action verification. For every action recommended in the article, confirm the applicable device, version, region and eligibility requirements; the exact official steps; how the reader can confirm success; and what to do if the option is unavailable. Verify that each cited source explicitly supports the claim beside it. Check whether a date or deadline applies to all users or only a specified edition, programme or region. Remove unsupported assumptions, future predictions presented as facts, and time-relative claims that will quickly become outdated; state absolute dates instead. If any important instruction or factual qualification is missing, mark the draft NEEDS EDITOR REVIEW rather than publish-ready.`;

/**
 * Phrasing that signals a Confirm step (Rule 2.5) inside a how-to
 * sequence. Lowercased; matched as a substring. Bare "confirm" was
 * intentionally removed (too many false positives on
 * "Microsoft has confirmed"); the surviving cues are the action
 * phrases an operator would actually write.
 */
const CONFIRM_CUES = [
  'should see', 'should now', 'you should', 'you will see', 'you will now',
  'verify', 'to verify', 'to confirm', 'check that', 'successfully',
  'succeeded', 'once complete', 'when complete', 'when done', 'when finished',
  'restart required', 'reboot required',
];

/**
 * Phrasing that signals an "if unavailable" fallback (Rule 2.6).
 * Matched as a substring.
 */
const UNAVAILABLE_CUES = [
  "if you don't see", "if you do not see", "if you don't find",
  'if you do not find', 'if unavailable', 'if not available',
  "if the option isn't", "if the option is not", "if it doesn't",
  "if it does not", 'if blocked', 'if delayed', 'if you cannot',
  'workaround', 'alternative', 'try this instead', 'as a fallback',
  'contact your', 'contact an', 'in that case', 'otherwise',
];

/**
 * Scope/eligibility signals for the prerequisite sub-check (reader-action
 * standard). A how-to section passes if ANY of these appears anywhere in its
 * heading + body — the breadth is deliberate: we only flag when the whole
 * section is silent about who or what it applies to. Covers device/OS names,
 * "Windows 11 24H2"-style version strings, and explicit eligibility/scope
 * phrasing ("Applies to ...", "You need ...", "If you have ...").
 */
const PREREQUISITE_CUES = [
  // Devices and platforms.
  'windows', 'ios', 'android', 'macos', 'iphone', 'ipad', 'pixel', 'galaxy',
  'steam deck', 'ps5', 'playstation', 'xbox', 'switch', 'linux', 'chromebook',
  // Version strings: "iOS 26", "Android 15", "24H2", "version 23H2".
  /\b(ios|android|windows|macos|iphone os)\s*\d/i,
  /\b\d{2}h\d\b/i,
  'version ',
  // Eligibility / scope phrasing.
  'requires', 'applies to', 'if you have', 'you need', 'you will need',
  'eligib', 'available to', 'prerequisite', 'before you begin',
  'what you need', 'who this', 'only works', 'supported', 'not available on',
  'not supported on', 'for users', 'for owners', 'if your device',
  'if your phone', 'if your pc',
];

/**
 * Time-relative framings the reader-action standard bans (the prompt already
 * tells the LLM to use absolute dates; this scan makes the ban checkable on
 * the shipped body). Substring-matched, case-insensitive. Absolute dates
 * ("October 14, 2026", "in January 2027") never flag, and "today" is
 * deliberately excluded — the live house drafts use "today" in stock-market
 * framings where it is the accurate word.
 */
const TIME_DECAY_PHRASES = [
  'as of mid', 'as of early', 'as of late', 'as of this', 'as of last',
  'as of the end of', 'earlier this month', 'earlier this week',
  'last week', 'last month', 'this week', 'this month', 'yesterday',
  'next week', 'next month', 'days away', 'weeks away', 'months away',
];

export interface AbsoluteLanguageHit {
  /** The matched absolute word/phrase (lowercased). */
  readonly word: string;
  /** The sentence that contains the hit. */
  readonly sentence: string;
  /** The 0-based offset of the sentence in the body. */
  readonly sentenceIndex: number;
}

export interface HowToSequenceGap {
  /** The heading (or "step 1" prefix) that introduces the sequence. */
  readonly heading: string;
  /** The body of the sequence, joined to one string for context. */
  readonly body: string;
  /** Which confirm/fallback sub-checks failed. */
  readonly missing: ReadonlyArray<'confirm' | 'if-unavailable'>;
}

export interface HowToPrereqGap {
  /** The heading (or "step 1" prefix) that introduces the sequence. */
  readonly heading: string;
  /** The body of the sequence, joined to one string for context. */
  readonly body: string;
}

export interface TimeDecayHit {
  /** The matched time-relative phrase (lowercased). */
  readonly phrase: string;
  /** The sentence that contains the hit. */
  readonly sentence: string;
  /** The 0-based offset of the sentence in the body. */
  readonly sentenceIndex: number;
}

export interface TechnicalAccuracyResult {
  readonly absoluteLanguageHits: readonly AbsoluteLanguageHit[];
  readonly howToGaps: readonly HowToSequenceGap[];
  readonly missingPrerequisites: readonly HowToPrereqGap[];
  readonly timeDecayHits: readonly TimeDecayHit[];
  readonly rulesParsed: number;
  readonly passed: boolean;
}

// ---------------------------------------------------------------------------
// Sentence splitting
// ---------------------------------------------------------------------------

/**
 * Splits a body into sentences. Simple rule: split on ".", "!", "?" when
 * followed by whitespace or end-of-string. Doesn't try to handle
 * abbreviations (e.g. "U.S.") — the worst case is a slightly over-eager
 * split, which surfaces as a slightly over-eager hit, never a missed one.
 */
export function splitSentences(body: string): string[] {
  const out: string[] = [];
  const re = /[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g;
  for (const m of body.matchAll(re)) {
    const s = (m[0] ?? '').trim();
    if (s.length > 0) out.push(s);
  }
  return out;
}

function sentenceHasProcedureCue(sentence: string): boolean {
  const lower = sentence.toLowerCase();
  return PROCEDURE_CUES.some((cue) => {
    const i = lower.indexOf(cue);
    if (i < 0) return false;
    // Require a word boundary at the end of the cue so e.g. "open" doesn't
    // match "opening". A simple non-letter check is enough for our cues.
    const after = lower[i + cue.length];
    return after === undefined || !/[a-z]/.test(after);
  });
}

// ---------------------------------------------------------------------------
// Absolute-language scan (Rule 3)
// ---------------------------------------------------------------------------

function sentenceAbsoluteWords(sentence: string): string[] {
  const lower = sentence.toLowerCase();
  const out: string[] = [];
  for (const word of ABSOLUTE_WORDS) {
    // Word-boundary match; multi-word phrases ("available now", "fixes the
    // issue") use the leading word's boundary.
    const head = word.split(' ')[0];
    const re = new RegExp(`\\b${head.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`, 'i');
    if (re.test(lower)) {
      // Multi-word phrase: verify the tail is also present (case-insensitive).
      if (word.includes(' ')) {
        if (lower.includes(word)) out.push(word);
      } else {
        out.push(word);
      }
    }
  }
  return out;
}

/**
 * Walks the body sentence-by-sentence and flags any sentence that BOTH
 * reads as a procedure cue (click/go to/install/etc.) AND carries an
 * absolute word. The two-cue conjunction is the disambiguator: "only the
 * US model is affected" carries "only" but no procedure cue, so it does
 * NOT flag. "Settings > Update is the only route" carries both, so it
 * flags.
 */
export function findAbsoluteLanguage(body: string): AbsoluteLanguageHit[] {
  const sentences = splitSentences(body);
  const out: AbsoluteLanguageHit[] = [];
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (!sentenceHasProcedureCue(s)) continue;
    for (const word of sentenceAbsoluteWords(s)) {
      out.push({ word, sentence: s, sentenceIndex: i });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// How-to sequence scan (Rules 2.5 and 2.6)
// ---------------------------------------------------------------------------

/**
 * Splits a body into a list of (heading, body) pairs. A "sequence" is any
 * block that opens with one of:
 *   - A `## Heading` line followed by prose
 *   - A numbered list ("1.", "2." or "1)", "2)") with at least 2 items
 * Returns the prose (or the list items joined) as the sequence body.
 */
export function findHowToSequences(body: string): Array<{ heading: string; body: string }> {
  const out: Array<{ heading: string; body: string }> = [];
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const heading = line.match(/^#{2,4}\s+(.+?)\s*$/);
    if (heading) {
      // Collect the prose and any list items that follow, until the next
      // heading or end of body.
      const collected: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j] ?? '';
        if (/^#{1,6}\s+/.test(next)) break;
        collected.push(next);
        j++;
      }
      const sectionBody = collected.join('\n').trim();
      if (sectionBody.length > 0) {
        out.push({ heading: heading[1] ?? '', body: sectionBody });
      }
      i = j;
      continue;
    }
    // Numbered list at top level: at least 2 consecutive "1." or "1)" items.
    const itemMatch = line.match(/^\s*(\d+)[.)]\s+(.+?)\s*$/);
    if (itemMatch) {
      const items: string[] = [itemMatch[2] ?? ''];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j] ?? '';
        const m = next.match(/^\s*(\d+)[.)]\s+(.+?)\s*$/);
        if (!m) break;
        items.push(m[2] ?? '');
        j++;
      }
      if (items.length >= 2) {
        out.push({ heading: `steps ${i + 1}–${i + items.length}`, body: items.join('\n') });
        i = j;
        continue;
      }
      i++;
      continue;
    }
    i++;
  }
  return out;
}

/**
 * Heuristic: is a section a "how-to" (action sequence) as opposed to a
 * background, news, or how-it-works block? Triggered by either:
 *   - The heading text mentions a step verb (install, set, configure,
 *     fix, update, reset, enable, disable, sign in, back up, restore,
 *     uninstall, switch, change, navigate, open, close, restart).
 *   - The body has at least 3 imperative clauses (lines starting with a
 *     verb in the procedure-cue list).
 */
const HOW_TO_HEADING_CUES = [
  'install', 'set up', 'setup', 'configure', 'fix', 'update', 'reset',
  'enable', 'disable', 'sign in', 'log in', 'back up', 'restore',
  'uninstall', 'switch', 'navigate', 'open', 'close', 'restart',
  'reboot', 'verify', 'check', 'migrate', 'move', 'transfer', 'connect',
  'disconnect', 'sync', 'add', 'remove', 'edit', 'create', 'delete',
];

/**
 * A heading is a how-to when its first word is an action verb. Substring
 * matching was too greedy ("What changed" matched "change") — the markdown
 * calls these "How to ..." sections, and the operator writes them that way.
 */
function headingStartsWithAction(heading: string): boolean {
  const firstWord = heading.trim().toLowerCase().split(/\s+/)[0] ?? '';
  // "how" → "how to install" / "how to reset", etc.
  if (firstWord === 'how') {
    const rest = heading.toLowerCase();
    return HOW_TO_HEADING_CUES.some((c) => rest.includes(c));
  }
  // Direct verb heading: "Install 24H2", "Reset your device", "Enable ..."
  return HOW_TO_HEADING_CUES.includes(firstWord);
}

export function isHowToSequence(heading: string, body: string): boolean {
  if (headingStartsWithAction(heading)) return true;
  // Body-level check: at least 3 lines start with a procedure cue.
  const lines = body.split('\n');
  let imperative = 0;
  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    if (PROCEDURE_CUES.some((c) => trimmed.startsWith(c))) imperative++;
  }
  return imperative >= 3;
}

function bodyHasCue(body: string, cues: readonly string[]): boolean {
  const lower = body.toLowerCase();
  return cues.some((c) => lower.includes(c));
}

/**
 * For each how-to sequence in the body, returns the sub-checks that
 * failed. The same sequence can fail on both Confirm and If-unavailable.
 */
export function findHowToGaps(body: string): HowToSequenceGap[] {
  const sequences = findHowToSequences(body);
  const out: HowToSequenceGap[] = [];
  for (const { heading, body: sectionBody } of sequences) {
    if (!isHowToSequence(heading, sectionBody)) continue;
    const missing: Array<'confirm' | 'if-unavailable'> = [];
    if (!bodyHasCue(sectionBody, CONFIRM_CUES)) missing.push('confirm');
    if (!bodyHasCue(sectionBody, UNAVAILABLE_CUES)) missing.push('if-unavailable');
    if (missing.length > 0) {
      out.push({ heading, body: sectionBody, missing });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reader-action sub-checks: prerequisites + time-decay (operator standard)
// ---------------------------------------------------------------------------

/**
 * PREREQUISITE_CUES mixes plain substrings and a couple of version-string
 * regexes; this helper matches either kind against already-lowercased text.
 */
function hasPrereqCue(lowerText: string): boolean {
  return PREREQUISITE_CUES.some((cue) =>
    typeof cue === 'string' ? lowerText.includes(cue) : cue.test(lowerText),
  );
}

/**
 * Every how-to sequence must state what it applies to: a device, OS or
 * version, or an eligibility/scope line somewhere in the section. A
 * procedure that never says who it is for sends every reader down a path
 * that may not exist on their device — the "Windows 11 24H2 steps, but my
 * PC is on 23H2" support-email pattern the reader-action standard targets.
 * Only flags when the whole section (heading + body) is silent on scope.
 */
export function findMissingPrerequisites(body: string): HowToPrereqGap[] {
  const sequences = findHowToSequences(body);
  const out: HowToPrereqGap[] = [];
  for (const { heading, body: sectionBody } of sequences) {
    if (!isHowToSequence(heading, sectionBody)) continue;
    const combined = `${heading}\n${sectionBody}`.toLowerCase();
    if (!hasPrereqCue(combined)) {
      out.push({ heading, body: sectionBody });
    }
  }
  return out;
}

/**
 * Flags time-relative framings that will be wrong or stale within weeks.
 * Splits the body into sentences and substring-matches each against
 * TIME_DECAY_PHRASES. Absolute dates never flag — the check is only about
 * framings anchored to the writing moment ("as of mid-October", "last
 * week", "six weeks away").
 */
export function findTimeDecayPhrases(body: string): TimeDecayHit[] {
  const sentences = splitSentences(body);
  const out: TimeDecayHit[] = [];
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const lower = s.toLowerCase();
    for (const phrase of TIME_DECAY_PHRASES) {
      if (lower.includes(phrase)) {
        out.push({ phrase, sentence: s, sentenceIndex: i });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Top-level entry
// ---------------------------------------------------------------------------

/**
 * Runs the deterministic technical-accuracy checks. Returns a result the
 * caller can surface as a warning or convert to a hold.
 */
export function checkTechnicalAccuracy(body: string): TechnicalAccuracyResult {
  // A body's "rules parsed" is the count of rule categories that actually
  // had a signal in the body. An empty body has no procedure sentences and
  // no how-to sections, so it parses 0 rules — same convention as
  // brief-compliance.ts: rulesParsed=0 means "nothing to check, stay
  // silent".
  const absoluteLanguageHits = findAbsoluteLanguage(body);
  const howToGaps = findHowToGaps(body);
  const missingPrerequisites = findMissingPrerequisites(body);
  const timeDecayHits = findTimeDecayPhrases(body);
  let rulesParsed = 0;
  if (splitSentences(body).some(sentenceHasProcedureCue)) rulesParsed++;
  if (findHowToSequences(body).some((s) => isHowToSequence(s.heading, s.body))) rulesParsed++;
  return {
    absoluteLanguageHits,
    howToGaps,
    missingPrerequisites,
    timeDecayHits,
    rulesParsed,
    passed:
      absoluteLanguageHits.length === 0 &&
      howToGaps.length === 0 &&
      missingPrerequisites.length === 0 &&
      timeDecayHits.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Warning renderer
// ---------------------------------------------------------------------------

const MAX_HITS = 3;

/**
 * Renders the technical-accuracy warning, or null when the body is clean
 * (or empty). Same shape as buildBriefComplianceWarning: a single string
 * the caller can drop into a job's warning field.
 */
export function buildTechnicalAccuracyWarning(
  result: TechnicalAccuracyResult,
): string | null {
  if (result.rulesParsed === 0 || result.passed) return null;
  const parts: string[] = [];
  if (result.absoluteLanguageHits.length > 0) {
    const shown = result.absoluteLanguageHits
      .slice(0, MAX_HITS)
      .map((h) => `"${h.word}" → ${h.sentence.slice(0, 90)}`)
      .join('; ');
    const more =
      result.absoluteLanguageHits.length > MAX_HITS
        ? ` (+${result.absoluteLanguageHits.length - MAX_HITS} more)`
        : '';
    parts.push(
      `${result.absoluteLanguageHits.length} absolute-language hit(s) in procedure sentences: ${shown}${more}`,
    );
  }
  if (result.howToGaps.length > 0) {
    const shown = result.howToGaps
      .slice(0, MAX_HITS)
      .map((g) => `"${g.heading}" missing ${g.missing.join(', ')}`)
      .join('; ');
    const more =
      result.howToGaps.length > MAX_HITS
        ? ` (+${result.howToGaps.length - MAX_HITS} more)`
        : '';
    parts.push(
      `${result.howToGaps.length} how-to section(s) missing required step(s): ${shown}${more}`,
    );
  }
  if (result.missingPrerequisites.length > 0) {
    const shown = result.missingPrerequisites
      .slice(0, MAX_HITS)
      .map((g) => `"${g.heading}"`)
      .join('; ');
    const more =
      result.missingPrerequisites.length > MAX_HITS
        ? ` (+${result.missingPrerequisites.length - MAX_HITS} more)`
        : '';
    parts.push(
      `${result.missingPrerequisites.length} how-to section(s) with no prerequisites/scope: ${shown}${more}`,
    );
  }
  if (result.timeDecayHits.length > 0) {
    const shown = result.timeDecayHits
      .slice(0, MAX_HITS)
      .map((h) => `"${h.phrase}" → ${h.sentence.slice(0, 90)}`)
      .join('; ');
    const more =
      result.timeDecayHits.length > MAX_HITS
        ? ` (+${result.timeDecayHits.length - MAX_HITS} more)`
        : '';
    parts.push(
      `${result.timeDecayHits.length} time-relative phrase(s) that will date quickly: ${shown}${more}`,
    );
  }
  return `Technical accuracy gate (deterministic): ${parts.join('; ')}.`;
}

// ---------------------------------------------------------------------------
// Rewrite feedback renderer
// ---------------------------------------------------------------------------

const MAX_FEEDBACK_ITEMS = 5;

/**
 * Local mirror of drafting-prompts' stripEmDashesForPrompt (house rule: no
 * em/en-dashes in model-facing strings). Duplicated rather than imported
 * because drafting-prompts now imports this module for the gate instruction
 * and a cycle would be worse than a 1-line copy.
 */
function stripDashesForFeedback(text: string): string {
  return text.replace(/\s*[\u2014\u2013]\s*/g, ', ').trim();
}

/**
 * Renders technical-accuracy failures as numbered fix items for the reviser,
 * the same shape as buildEvidenceConsistencyFeedback. Null when the body is
 * clean (or has nothing to check) so the caller can drop it into the
 * feedback join harmlessly. House rule: no em/en-dashes in model-facing
 * feedback strings.
 */
export function buildTechnicalAccuracyFeedback(
  result: TechnicalAccuracyResult,
): string | null {
  if (result.rulesParsed === 0 || result.passed) return null;
  const items: string[] = [];
  for (const hit of result.absoluteLanguageHits) {
    const shown = stripDashesForFeedback(hit.sentence).slice(0, 140);
    items.push(
      `The procedure sentence "${shown}" uses absolute language ("${hit.word}"). ` +
        'Rewrite it as what is confirmed or one verified route among others, not the only or guaranteed route, unless an authoritative source you retrieved explicitly says so.',
    );
  }
  for (const gap of result.howToGaps) {
    const heading = stripDashesForFeedback(gap.heading);
    if (gap.missing.includes('confirm')) {
      items.push(
        `The how-to section "${heading}" has no success check. Add a short Confirm step that tells the reader how they verify the procedure worked.`,
      );
    }
    if (gap.missing.includes('if-unavailable')) {
      items.push(
        `The how-to section "${heading}" has no fallback. Add a safe "if you do not see this option" path (delay, regional difference, alternative route, or where to get official help).`,
      );
    }
  }
  for (const gap of result.missingPrerequisites) {
    const heading = stripDashesForFeedback(gap.heading);
    items.push(
      `The how-to section "${heading}" never says what it applies to. Open it by stating the device, OS version, region or eligibility requirement the reader needs before starting (for example, "Applies to Windows 11 24H2 on devices enrolled in the Release Preview channel").`,
    );
  }
  for (const hit of result.timeDecayHits) {
    const shown = stripDashesForFeedback(hit.sentence).slice(0, 140);
    items.push(
      `The sentence "${shown}" uses the time-relative phrase "${hit.phrase}", which will read as stale within weeks. State the absolute date (and who the date applies to) instead.`,
    );
  }
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_FEEDBACK_ITEMS);
  return [
    'TECHNICAL ACCURACY (deterministic checks against the Accuracy and Practical Instructions Standard, fix each numbered item):',
    ...shown.map((s, i) => `${i + 1}. ${s}`),
    ...(items.length > MAX_FEEDBACK_ITEMS
      ? [`...and ${items.length - MAX_FEEDBACK_ITEMS} more similar issue(s).`]
      : []),
  ].join('\n');
}
