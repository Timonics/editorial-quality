/**
 * AI-hallmark detection (batch B4) — the mechanical body-level companion to
 * the prompt-level bans in drafting-prompts.ts. The prompt tells the model
 * what not to emit; this module counts what it emitted anyway, so the
 * revise loop can keep working on a draft that still reads as generic AI
 * writing even when the EQ score and voice-match both pass.
 *
 * Two rule families, mirroring drafting-prompts.ts exactly:
 *
 *   - banned phrases (BANNED_PHRASES): the ~30 beat/template tells checked
 *     per body sentence, after normalizeForCadenceMatching (curly quotes,
 *     NBSPs, and markdown emphasis chars would otherwise silently miss).
 *   - hard mirror constructions (MIRROR_CONSTRUCTION_RE): the "X is not Y.
 *     It is Z." two-sentence reframe. HARD only — the SOFT variant
 *     (comma-splice / dash boundary) is detected separately and surfaced as
 *     a WARNING ONLY, per the drafting-prompts.ts contract: a hard gate on
 *     soft mirrors pushes the model to drop needed caveats.
 *
 * Hits NEVER zero the overall score (unlike the cadence pass-bar): the
 * `ai_hallmark_hits` metric is a soft EDITORIAL signal. They DO keep the
 * revise loop running (a dedicated repair budget in the use case, batch B4)
 * and they DO produce targeted revise feedback with quoted spans and rule
 * names.
 *
 * All model-facing strings built here pass quoted draft text through
 * stripEmDashesForPrompt — no em-dashes in feedback (house rule).
 */
import {
  BANNED_PHRASES,
  MIRROR_CONSTRUCTION_RE,
  MIRROR_CONSTRUCTION_SOFT_RE,
  normalizeForCadenceMatching,
  stripEmDashesForPrompt,
} from '../../drafting/domain/drafting-prompts';
import { splitSentencesGuarded } from './sentence-split-guarded';

export interface AiHallmarkHit {
  /** Machine-readable rule family, surfaced verbatim in revise feedback. */
  readonly rule: 'banned-phrase' | 'mirror-construction' | 'mirror-construction-soft';
  /** The specific phrase (banned-phrase) or construction name (mirror). */
  readonly detail: string;
  /** The offending sentence or matched span, whitespace-collapsed. */
  readonly span: string;
}

/** Max hits quoted in one feedback block, so the feedback stays actionable. */
const MAX_FEEDBACK_HITS = 5;
/** Longest quoted span, so a runaway sentence cannot bloat the prompt. */
const SPAN_MAX_CHARS = 160;

/** Pre-normalized lowercase phrase list — the body is normalized the same way before matching. */
const NORMALIZED_BANNED_PHRASES: readonly string[] = BANNED_PHRASES.map((p) =>
  normalizeForCadenceMatching(p).toLowerCase(),
);

function cleanSpan(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, SPAN_MAX_CHARS);
}

function collectHits(normalized: string, includeSoft: boolean): AiHallmarkHit[] {
  const hits: AiHallmarkHit[] = [];
  const seen = new Set<string>();
  const push = (hit: AiHallmarkHit): void => {
    const key = `${hit.rule}|${hit.detail}|${hit.span}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  // Banned phrases: one hit per phrase per sentence.
  for (const sentence of splitSentencesGuarded(normalized)) {
    const lower = sentence.toLowerCase();
    for (let i = 0; i < NORMALIZED_BANNED_PHRASES.length; i++) {
      const phrase = NORMALIZED_BANNED_PHRASES[i];
      if (lower.includes(phrase)) {
        push({ rule: 'banned-phrase', detail: phrase, span: cleanSpan(sentence) });
      }
    }
  }

  // Hard mirror constructions over the whole normalized body. The regex has
  // no global flag (it is shared with the prompt layer), so build a local
  // copy for matchAll. Case is preserved — the pattern requires capitalized
  // sentence openers.
  for (const m of normalized.matchAll(new RegExp(MIRROR_CONSTRUCTION_RE.source, 'g'))) {
    push({ rule: 'mirror-construction', detail: 'X is not Y. It is Z.', span: cleanSpan(m[0]) });
  }

  if (includeSoft) {
    for (const m of normalized.matchAll(new RegExp(MIRROR_CONSTRUCTION_SOFT_RE.source, 'g'))) {
      push({ rule: 'mirror-construction-soft', detail: 'X is not Y, it is Z (soft boundary)', span: cleanSpan(m[0]) });
    }
  }

  return hits;
}

/**
 * HARD hits: banned phrases + hard mirror constructions. These feed the
 * ai_hallmark_hits metric, the revise-loop condition, and revise feedback.
 */
export function findAiHallmarkHits(body: string): AiHallmarkHit[] {
  return collectHits(normalizeForCadenceMatching(body), false);
}

/**
 * SOFT mirror hits ONLY (comma-splice / dash boundary). Warning channel —
 * never counted in the metric, never a rewrite trigger (see the HARD vs SOFT
 * contract in drafting-prompts.ts).
 */
export function findSoftMirrorHits(body: string): AiHallmarkHit[] {
  return collectHits(normalizeForCadenceMatching(body), true).filter(
    (h) => h.rule === 'mirror-construction-soft',
  );
}

/**
 * Model-facing revise feedback for hard hits: quoted spans + rule names.
 * Returns null when there is nothing to fix. No em-dashes in the output.
 */
export function buildAiHallmarkFeedback(hits: readonly AiHallmarkHit[]): string | null {
  if (hits.length === 0) return null;
  const lines = [
    `AI HALLMARKS (mechanical check, failed): the draft contains ${hits.length} phrase/construction hit(s) that read as generic AI writing, not this writer's voice.`,
    'Rewrite every flagged span: remove the phrase or restructure the sentence so it sounds like a specific person reporting. Do not just swap synonyms one-for-one.',
  ];
  for (const h of hits.slice(0, MAX_FEEDBACK_HITS)) {
    lines.push(`- [${h.rule}: ${stripEmDashesForPrompt(h.detail)}] "${stripEmDashesForPrompt(h.span)}"`);
  }
  if (hits.length > MAX_FEEDBACK_HITS) {
    lines.push(`- ...and ${hits.length - MAX_FEEDBACK_HITS} more flagged hit(s).`);
  }
  return lines.join('\n');
}

/** Operator-facing WARNING text for soft mirror hits (warning-only channel). */
export function buildSoftMirrorWarning(hits: readonly AiHallmarkHit[]): string | null {
  if (hits.length === 0) return null;
  const shown = hits
    .slice(0, 3)
    .map((h) => `"${stripEmDashesForPrompt(h.span)}"`)
    .join('; ');
  const more = hits.length > 3 ? ` (+${hits.length - 3} more)` : '';
  return (
    `Soft mirror construction(s) detected (warning only, not a ship-stopper): ${hits.length} comma-splice ` +
    `or dash-boundary "X is not Y, it is Z" construction(s): ${shown}${more}. Review whether each is a genuine AI flourish or a needed caveat; soften only the flourishes.`
  );
}
