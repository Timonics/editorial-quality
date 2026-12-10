/**
 * Targeted span repair — the surgical alternative to whole-article
 * rewriting for verification findings.
 *
 * Why this exists (operator review, 2026-10): when the verification layers
 * flag a copied passage or a contradicted claim, the only remedy the
 * pipeline had was the score-driven rewrite loop — a full re-draft that
 * can fix the flagged sentence while breaking three others, at full
 * drafting cost. This module instead:
 *
 *   1. COLLECTS repair units: the exact draft sentence behind each flagged
 *      item (verbatim plagiarism span, contradicted claim, unretrieved
 *      citation link), with the rule it violates and the evidence it
 *      conflicts with. Units are deduped by sentence and capped.
 *   2. Sends them to ONE fresh-context LLM call that returns replacement
 *      text per unit and nothing else (see buildSpanRepairPrompt).
 *   3. SPLICES the replacements back deterministically in code — the model
 *      never touches the article directly, so a repair cannot silently
 *      rewrite neighbouring sentences. A unit whose sentence cannot be
 *      located uniquely in the body is skipped, not guessed.
 *   4. The caller re-runs ONLY the deterministic checks on the repaired
 *      body. Anything still flagged after this one repair batch is a hard
 *      hold for a human; there is no repair retry loop.
 *
 * Deterministic by construction where it matters: sentence location,
 * splicing, and the re-check contain no model judgment. Model judgment is
 * confined to writing a replacement sentence under a strict contract.
 */
import { z } from 'zod';
import { stripJsonFences } from './drafting-prompts';
import type { ConsistencyCheckResult } from './consistency-check';
import type { PlagiarismVerdict, VerbatimSpan } from './plagiarism-check';
import type { ClaimVerificationResult } from './ports/llm.port';
import type { SpanRepairUnit } from './ports/llm.port';

/** Upper bound on repair units per batch, so the repair call stays bounded. */
export const MAX_REPAIR_UNITS = 8;

/** Caps for the model-facing prompt, mirroring claim-verification.ts. */
const MAX_SENTENCE_CHARS = 400;
const MAX_PARAGRAPH_CHARS = 800;
const MAX_EVIDENCE_CHARS = 600;

/**
 * Word tokens with character offsets, case-insensitive. Same normalization
 * idea as plagiarism-check.ts (punctuation-insensitive word matching) but
 * case-insensitive here because needles come from several sources:
 * plagiarism span text is already lowercased, claim text from the verifier
 * is not.
 */
function wordTokens(text: string): Array<{ word: string; start: number; end: number }> {
  const out: Array<{ word: string; start: number; end: number }> = [];
  for (const m of text.toLowerCase().matchAll(/[a-z0-9']+/g)) {
    out.push({ word: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  return out;
}

/**
 * Sentence boundaries: a sentence ends at [.!?] followed by whitespace or
 * end of string, or at end of input for a trailing unterminated chunk.
 * Imperfect on abbreviations ("p.m.") — accepted: a unit that lands on a
 * wrong boundary is caught by the uniqueness check and the deterministic
 * re-check, and falls back to the hold path, not silent corruption.
 *
 * URLs are masked first ('.' '!' '?' inside a URL become 'x', SAME LENGTH
 * so offsets are preserved) — otherwise the dot in "example.com" splits
 * the sentence mid-URL and a citation sentence can never be located.
 */
function sentenceRanges(body: string): Array<{ start: number; end: number }> {
  const masked = body.replace(/https?:\/\/[^\s]+/g, (url) => url.replace(/[.!?]/g, 'x'));
  const ranges: Array<{ start: number; end: number }> = [];
  const re = /[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g;
  for (const m of masked.matchAll(re)) {
    const text = m[0];
    const leading = /^\s*/.exec(text)?.[0].length ?? 0;
    const trailing = /\s*$/.exec(text)?.[0].length ?? 0;
    ranges.push({ start: (m.index ?? 0) + leading, end: (m.index ?? 0) + text.length - trailing });
  }
  return ranges;
}

/** The \n\n-delimited block containing a character offset (paragraph context). */
function paragraphOf(body: string, offset: number): string {
  const blocks = body.split(/\n{2,}/);
  let cursor = 0;
  for (const block of blocks) {
    if (offset >= cursor && offset < cursor + block.length) return block;
    cursor += block.length + 2;
  }
  return body;
}

/**
 * Locates the sentence (and its paragraph) containing a needle's word run.
 * Returns null when the needle's words do not appear contiguously in the
 * body. The caller separately verifies the located sentence occurs in the
 * body exactly once before splicing (see spliceRepairs) — a sentence that
 * appears twice is ambiguous and must not be auto-replaced.
 */
export function findSentenceForWords(
  body: string,
  needleWords: string[],
): { sentence: string; paragraph: string } | null {
  if (needleWords.length === 0) return null;
  const tokens = wordTokens(body);
  const needle = needleWords.map((w) => w.toLowerCase());
  for (let i = 0; i + needle.length <= tokens.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (tokens[i + j].word !== needle[j]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const hitStart = tokens[i].start;
    const hitEnd = tokens[i + needle.length - 1].end;
    const sentence = sentenceRanges(body).find((s) => s.start <= hitStart && hitEnd <= s.end);
    if (!sentence) return null;
    return {
      sentence: body.slice(sentence.start, sentence.end),
      paragraph: paragraphOf(body, hitStart),
    };
  }
  return null;
}

/** Word-split helper for normalized needles (plagiarism span text, claim text). */
export function needleWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}

export interface RepairUnitSource {
  readonly plagiarism: PlagiarismVerdict;
  readonly verification: ClaimVerificationResult | null;
  readonly consistency: ConsistencyCheckResult;
}

const PLAGIARISM_RULE =
  'This sentence copies a passage verbatim from a retrieved source. Rewrite it in your own words ' +
  'and sentence structure while keeping the same facts. Do not swap synonyms one for one; restructure.';

const CONTRADICTED_RULE =
  'This sentence states something that conflicts with the retrieved evidence below. Correct the ' +
  'sentence to match the evidence, or remove the claim.';

const UNRETRIEVED_LINK_RULE =
  'This sentence cites a URL that was never retrieved during research, so the citation cannot be ' +
  'verified. Remove the link and keep the sentence only if its content stands without the citation; ' +
  'otherwise cut the sentence. Never invent a replacement URL.';

/**
 * Builds the deduped, capped repair-unit list from the three verification
 * signals, in priority order: verbatim plagiarism first (a ship-stopper),
 * then contradicted/misrepresented claims, then unretrieved citation
 * links. Units whose sentence cannot be located in the body are dropped
 * here — they fall through to the warning/hold path, where a human sees
 * them.
 */
export function collectSpanRepairUnits(body: string, sources: RepairUnitSource): SpanRepairUnit[] {
  const units: SpanRepairUnit[] = [];
  const seenSentences = new Set<string>();

  const push = (
    locate: () => { sentence: string; paragraph: string } | null,
    unit: () => Omit<SpanRepairUnit, 'sentence' | 'paragraph'>,
  ): void => {
    if (units.length >= MAX_REPAIR_UNITS) return;
    const located = locate();
    if (!located) return;
    if (seenSentences.has(located.sentence)) return;
    seenSentences.add(located.sentence);
    units.push({ ...located, ...unit() });
  };

  for (const span of sources.plagiarism.spans) {
    const spanRef: VerbatimSpan = span;
    push(
      () => findSentenceForWords(body, needleWords(spanRef.text)),
      () => ({
        kind: 'plagiarism',
        rule: PLAGIARISM_RULE,
        conflictingEvidence:
          `Verbatim copy of ${spanRef.sourceUrl}: "${spanRef.text.slice(0, MAX_EVIDENCE_CHARS)}"`,
      }),
    );
  }

  if (sources.verification) {
    for (const v of sources.verification.verdicts) {
      if (v.verdict !== 'contradicted') continue;
      push(
        () => findSentenceForWords(body, needleWords(v.claim)),
        () => ({
          kind: 'contradicted_claim',
          rule: CONTRADICTED_RULE,
          conflictingEvidence: [
            v.evidenceUrl ? `Conflicting source: ${v.evidenceUrl}` : null,
            v.note ? `Verifier note: ${v.note}` : null,
          ]
            .filter(Boolean)
            .join('\n') || null,
        }),
      );
    }
    for (const m of sources.verification.misrepresentations) {
      push(
        () => findSentenceForWords(body, needleWords(m.articleSays)),
        () => ({
          kind: 'contradicted_claim',
          rule: CONTRADICTED_RULE,
          conflictingEvidence: `Source ${m.sourceUrl} actually says: "${m.sourceSays.slice(0, MAX_EVIDENCE_CHARS)}"`,
        }),
      );
    }
  }

  for (const url of sources.consistency.unretrievedLinks) {
    push(
      () => {
        const idx = body.indexOf(url);
        if (idx < 0) return null;
        const sentence = sentenceRanges(body).find((s) => s.start <= idx && idx + url.length <= s.end);
        if (!sentence) return null;
        return { sentence: body.slice(sentence.start, sentence.end), paragraph: paragraphOf(body, idx) };
      },
      () => ({
        kind: 'unretrieved_link',
        rule: UNRETRIEVED_LINK_RULE,
        conflictingEvidence: `URL not in the retrieved evidence set: ${url}`,
      }),
    );
  }

  return units;
}

/**
 * Deterministic splice: applies the model's replacements to the body by
 * exact-sentence replacement, in unit order, on the evolving text.
 *
 * A replacement is accepted only when ALL of these hold:
 *   - the unit index exists and the replacement is a non-empty single line,
 *   - the replacement differs from the original sentence (an unchanged
 *     sentence fixes nothing — the empty string is the model's declared
 *     "cannot fix without inventing" escape hatch, and also rejected here),
 *   - the original sentence still occurs in the body EXACTLY ONCE.
 * Anything else counts the unit as failed and leaves the body untouched
 * for that unit, so the re-check (and the hold) sees the real state.
 */
export function spliceRepairs(
  body: string,
  units: readonly SpanRepairUnit[],
  repairs: ReadonlyArray<{ index: number; replacement: string }>,
): { body: string; repaired: number; failed: number } {
  const byIndex = new Map<number, string>();
  for (const r of repairs) byIndex.set(r.index, r.replacement);

  let current = body;
  let repaired = 0;
  let failed = 0;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (!byIndex.has(i)) {
      failed++;
      continue;
    }
    const replacement = (byIndex.get(i) ?? '').trim();
    if (replacement.length === 0 || replacement.includes('\n') || replacement === unit.sentence) {
      failed++;
      continue;
    }
    const occurrences = current.split(unit.sentence).length - 1;
    if (occurrences !== 1) {
      failed++;
      continue;
    }
    current = current.replace(unit.sentence, replacement);
    repaired++;
  }

  return { body: current, repaired, failed };
}

const repairItemSchema = z.object({
  index: z.number().int().min(0),
  replacement: z.string(),
});

const repairResponseSchema = z.object({
  repairs: z.array(repairItemSchema).max(MAX_REPAIR_UNITS).default([]),
});

/** Parses the repair model's JSON; null when unparseable (caller reprompts once). */
export function parseSpanRepairResponse(text: string): Array<{ index: number; replacement: string }> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
  const result = repairResponseSchema.safeParse(parsed);
  if (!result.success) return null;
  return result.data.repairs;
}

export const SPAN_REPAIR_JSON_REPROMPT =
  'That was not valid JSON matching the required shape. Output ONLY the JSON object described above — no ' +
  'markdown code fences, no commentary, nothing before or after it.';

const REPAIR_RULES = [
  'Fix only the violation named in the item. Keep every fact, number, date, time, and name that the rule does not require changing.',
  'Never introduce a new fact, number, date, name, source, or URL. The replacement must be supportable from the item alone.',
  'One sentence in, one sentence out: match the original register and approximate length.',
  'If the violation cannot be fixed without inventing information, output an empty string for that item.',
];

/**
 * Self-contained repair prompt: every item carries its sentence, its
 * paragraph context, its rule, and its conflicting evidence inline — the
 * call runs in a fresh message list (the adapter's job) so nothing from
 * the drafting conversation leaks in. Model-facing text: no em-dashes
 * (house style).
 */
export function buildSpanRepairPrompt(units: readonly SpanRepairUnit[]): string {
  const items = units.map((u, i) => {
    const lines = [
      `ITEM ${i} [${u.kind}]`,
      `SENTENCE: "${u.sentence.slice(0, MAX_SENTENCE_CHARS)}"`,
      `PARAGRAPH CONTEXT: "${u.paragraph.slice(0, MAX_PARAGRAPH_CHARS)}"`,
      `RULE: ${u.rule}`,
    ];
    if (u.conflictingEvidence) lines.push(`CONFLICTING EVIDENCE: ${u.conflictingEvidence}`);
    return lines.join('\n');
  });

  return [
    `You are a surgical copy-repair pass working on an article draft. You are given ${units.length} independent ` +
      'repair items. Each item names one sentence from the draft, the paragraph it sits in, the rule the sentence ' +
      'violates, and in some cases the evidence it conflicts with. Write a replacement sentence for each item ' +
      'that fixes the violation.',
    '',
    'Rules for every replacement:',
    ...REPAIR_RULES.map((r) => `- ${r}`),
    '',
    ...items,
    '',
    `Return ONLY a single JSON object with exactly one entry per item, in order: ` +
      '{"repairs": [{"index": 0, "replacement": "..."}, ...]}. ' +
      'No markdown code fences, no commentary, nothing before or after the JSON.',
  ].join('\n');
}
