/**
 * Absence-claim sweep — the anti-fabricated-negative layer (2026-11, live
 * failure: an iOS 27.2 draft asserted "no confirmed release date", "no beta
 * could be verified" and "no features to report" weeks after the update
 * shipped; every existing gate passed because they all examine claims that
 * CARRY evidence — cited URLs, numbers, ledger entries. An absence claim has
 * none of those, and a model whose training data ends before the event reads
 * its own ignorance as fact.
 *
 * Philosophy (same as evidence-grounding.ts): never trust the generator's
 * self-reported carefulness. `findAbsenceClaims` extracts sentences that
 * assert absence from the body IN CODE; a one-shot judge call then compares
 * each against the retrieved evidence and quotes any contradiction. The
 * use case turns contradictions into mandatory revision feedback and holds
 * the job when they survive the revision budget.
 */

/** A sentence from the draft that asserts absence/ignorance as fact. */
export interface AbsenceClaim {
  /** The matched sentence, verbatim. */
  sentence: string;
  /** Which pattern family matched (operator-facing categorization). */
  kind: 'no-date-or-release' | 'unverified' | 'unknown-status' | 'no-information' | 'speculative-timeline';
}

/** A judge verdict: the evidence states the very thing the claim denies. */
export interface AbsenceContradiction {
  /** The draft sentence asserting absence (echoed for splice-level feedback). */
  claim: string;
  /** Exact words from the evidence that contradict the claim. */
  quote: string;
  url: string;
}

/**
 * Sentence-level patterns for absence assertions. Deliberately conservative:
 * a sentence must DENY knowledge/status to match; hedged questions ("will it
 * release?") and reported speech ("Apple has not announced") attributed to a
 * source are left alone unless they assert the absence as the article's own
 * fact — the judge pass is the arbiter, this scan only nominates.
 */
const PATTERNS: ReadonlyArray<{ kind: AbsenceClaim['kind']; re: RegExp }> = [
  {
    kind: 'no-date-or-release',
    re: /\b(?:no|not)\s+(?:confirmed|official|specific|announced|set|given)\s+(?:release\s+)?date\b/i,
  },
  { kind: 'no-date-or-release', re: /\b(?:has|have|had)\s+not\s+(?:yet\s+)?(?:been\s+)?(?:released|launched|announced|confirmed|made\s+available)\b/i },
  { kind: 'no-date-or-release', re: /\bwithout\s+(?:a\s+)?(?:confirmed|official|announced|set)\s+(?:release\s+)?date\b/i },
  { kind: 'unknown-status', re: /\b(?:remains?|is|are|stays?|still)\s+(?:unconfirmed|unknown|unclear|undated|unannounced|unreported)\b/i },
  { kind: 'unknown-status', re: /\bit\s+is\s+(?:not\s+yet\s+)?(?:known|clear)\s+whether\b/i },
  { kind: 'unknown-status', re: /\b(?:there\s+is|there\s+are)\s+no\s+(?:confirmed|official|reported)\b/i },
  { kind: 'unknown-status', re: /\bnothing\s+(?:has\s+been|is)\s+(?:announced|confirmed|revealed|reported)\b/i },
  { kind: 'unverified', re: /\bcould\s+not\s+be\s+verif/i },
  { kind: 'unverified', re: /\bno\s+[a-z][\w-]*\s+could\s+be\s+verif/i },
  { kind: 'unverified', re: /\bcannot\s+(?:yet\s+)?be\s+verif/i },
  { kind: 'unverified', re: /\b(?:has|have)\s+not\s+been\s+verif/i },
  { kind: 'no-information', re: /\bno\s+(?:features|details|information|word|news|specs?)\s+(?:to\s+report|are\s+available|has\s+(?:emerged|been\s+shared|surfaced))\b/i },
  {
    kind: 'speculative-timeline',
    re: /\b(?:usually|typically|generally|historically|tend\s+to|based\s+on\s+(?:past|previous|historical))\b[^.!?]*\b(?:land|arrive|launch|release|ship|drop|debut)\b/i,
  },
];

/** Sentences examined per sweep — the judge call costs scale with this. */
const MAX_CLAIMS_PER_SWEEP = 10;

const splitSentences = (body: string): string[] =>
  body
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const normalize = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Extracts absence-asserting sentences from a draft body. Dedupes by
 * normalized text and caps the list (the scan nominates; the judge decides).
 */
export function findAbsenceClaims(body: string): AbsenceClaim[] {
  const out: AbsenceClaim[] = [];
  const seen = new Set<string>();
  for (const sentence of splitSentences(body)) {
    for (const { kind, re } of PATTERNS) {
      if (!re.test(sentence)) continue;
      const key = normalize(sentence);
      if (seen.has(key)) break;
      seen.add(key);
      out.push({ sentence, kind });
      break;
    }
    if (out.length >= MAX_CLAIMS_PER_SWEEP) break;
  }
  return out;
}

/** One evidence snippet as the judge sees it. */
export interface AbsenceEvidenceItem {
  url: string;
  content: string;
}

/**
 * The judge prompt: for each absence claim, does the evidence state the very
 * thing the claim denies? The default verdict is NO CONTRADICTION — absence
 * in the evidence is not contradiction; only a snippet that affirmatively
 * reports the denied fact counts.
 */
export function buildAbsenceContradictionPrompt(
  claims: readonly AbsenceClaim[],
  evidence: readonly AbsenceEvidenceItem[],
): string {
  return [
    'You are auditing a drafted article for FALSE ABSENCE CLAIMS: sentences that assert something is unknown, ' +
      'unconfirmed, unreleased, undated or unreported when the article\'s own research evidence says otherwise.',
    '',
    'CLAIMS EXTRACTED FROM THE DRAFT:',
    ...claims.map((c, i) => `${i + 1}. ${c.sentence}`),
    '',
    "THE ARTICLE'S RESEARCH EVIDENCE (retrieved pages, URL + content):",
    ...evidence.flatMap((e, i) => [`[${i + 1}] ${e.url}`, e.content.slice(0, 1200)]),
    '',
    'For EACH claim, decide whether the evidence CONTRADICTS it: some snippet affirmatively states the very thing ' +
      'the claim denies (a date that IS set, a release that HAS happened, features that ARE reported, a beta that ' +
      'WAS seeded). Quote the exact contradicting words and give its source URL.',
    '',
    'Rules:',
    '- "No contradiction" is the default. Absence of the fact in the evidence is NOT a contradiction.',
    '- Only quote text that directly and affirmatively reports the denied fact.',
    '- Check every claim; miss nothing. A contradiction the audit misses ships to readers.',
    '',
    'Reply with a single JSON object and nothing else:',
    '{"contradictions": [{"claim": <the exact draft sentence>, "quote": <exact words from the evidence>, "url": <source url>}]}',
    'Use an empty array when nothing is contradicted.',
  ].join('\n');
}

/** Lenient JSON read of the judge reply (same tolerance as the other parsers). */
export function parseAbsenceContradictions(text: string): AbsenceContradiction[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (typeof raw !== 'object' || raw === null) return [];
  const list = (raw as Record<string, unknown>).contradictions;
  if (!Array.isArray(list)) return [];
  const out: AbsenceContradiction[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const c = item as Record<string, unknown>;
    if (typeof c.claim !== 'string' || typeof c.quote !== 'string' || typeof c.url !== 'string') continue;
    const claim = c.claim.trim();
    const quote = c.quote.trim();
    if (claim === '' || quote === '') continue;
    out.push({ claim, quote, url: c.url.trim() });
  }
  return out;
}

/**
 * Revision feedback: quoted contradiction per claim, so the reviser can
 * splice the sourced fact in place of the fabricated negative.
 */
export function buildAbsenceClaimFeedback(contradictions: readonly AbsenceContradiction[]): string {
  if (contradictions.length === 0) return '';
  return [
    `ABSENCE CLAIMS CONTRADICTED BY THE ARTICLE'S OWN RESEARCH (${contradictions.length}): the draft asserts ` +
      'something is unknown or has not happened that the research itself reports. Fabricated negatives are ' +
      'factually wrong even though they read as caution.',
    ...contradictions.map(
      (c, i) =>
        `${i + 1}. The draft says: "${c.claim}"\n` +
        `   The evidence already reports it: "${c.quote}" (${c.url})\n` +
        '   Rewrite the sentence to state the sourced fact, with a link to that source.',
    ),
    'Fix every listed sentence. Do not re-answer any of them with the absence claim in another form.',
  ].join('\n');
}
