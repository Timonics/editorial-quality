import type { ArticleScore } from './ports/scoring.port';
import type { SiteThreshold, ThresholdVerdict } from './threshold';
import type { FeatureDeviation, VoiceMatchResult } from '../../persona/domain/voice-match';
import type { FeedbackCategory } from '../../feedback/domain/editor-feedback';
import type { EvidenceGroundingResult } from '../../drafting/domain/evidence-grounding';
import type { ConsistencyCheckResult } from '../../drafting/domain/consistency-check';
import { stripEmDashesForPrompt } from '../../drafting/domain/drafting-prompts';

/** How many of a failed category's weakest metrics to name specifically, so the model fixes the real problem instead of guessing. */
const WEAKEST_METRICS_PER_CATEGORY = 2;
/**
 * How many of the most-deviating voice features to name specifically.
 * Raised from 3 to 5 (2026-08-21, real data): 3 real drafts on the same
 * writer all flagged on the same two features (meanParagraphLength,
 * attributionDensity), yet the 4th/5th-largest deviations were never
 * named in feedback at all despite still counting toward the aggregate
 * distance every rewrite — the model had no way to know they existed.
 * voice-match.ts's TOP_DEVIATING_FEATURES is already 5, so this just
 * stops throwing 2 of those 5 away before they reach the model.
 */
const TOP_DRIFT_FEATURES_FOR_FEEDBACK = 5;

/**
 * ZIN-5217: editor-submitted feedback for the rewrite loop.
 *
 * Carries the same 3 signals the editor captured against a shipped draft
 * (the 7 fixed P5 categories, the pass-the-voice verdict, and the
 * free-text note) into the model's revise prompt. Plumbed through
 * `buildRewriteFeedback` rather than `LlmPort.reviseArticle` so the LLM
 * port's contract stays provider-agnostic — every LlmPort impl
 * (every provider) inherits this behavior
 * without needing changes.
 */
export interface EditorGuidance {
  readonly flaggedCategories: readonly FeedbackCategory[];
  readonly voiceVerdict: 'pass' | 'fail';
  readonly note?: string;
}

/**
 * Builds the pass-bar feedback section (Ticket 5). Returns one
 * formatted bullet per PassBarFailure, or null when the pass-bar passed.
 *
 * Each bullet is the EXACT reason text already built by
 * `buildPassBarReason` in mechanical-metrics.ts — including the
 * observed value, the target range, and a concrete actionable fix
 * ("Vary them — short (20-40 words) for emphasis, longer (80-120) for
 * detail."). The reason text is calibrated to the cadence block in
 * buildSystemPrompt so the model gets feedback in the same language
 * it was given the rule.
 *
 * Why we reuse the reason text verbatim instead of regenerating:
 * - Single source of truth — if the reason wording changes, both the
 *   dashboard (Ticket 6) and the rewrite prompt update together
 * - Guarantees consistency between what the dashboard shows the
 *   operator and what the rewrite loop tells the model
 */
function buildPassBarSection(passBar: ArticleScore['passBarResult']): string | null {
  if (passBar.pass) return null;
  const lines: string[] = [
    `Cadence pass-bar FAILED (${passBar.failures.length} rule${passBar.failures.length === 1 ? '' : 's'} violated — must fix ALL of these, not just the first):`,
    ...passBar.failures.map((f) => `    - ${f.reason}`),
  ];
  return lines.join('\n');
}

/**
 * Known real-world scaling factors for features whose raw value hides
 * an arbitrary normalization constant (see style-vector.ts's
 * vectorizeArticle — e.g. meanParagraphLength is words/paragraph
 * divided by 200). A bare "0.174 vs 0.092" gives the model no way to
 * act on it without independently knowing that constant. Features not
 * listed here are already per-sentence densities in their natural
 * unit and are reported as-is. Found live, 2026-08-21: this was likely
 * a real contributor to 3 consecutive rewrite attempts failing to
 * close the gap on the same feature (meanParagraphLength).
 */
const FEATURE_UNIT_SCALE: Partial<Record<string, { factor: number; unit: string }>> = {
  meanSentenceLength: { factor: 50, unit: 'words per sentence' },
  meanParagraphLength: { factor: 200, unit: 'words per paragraph' },
  avgWordLength: { factor: 10, unit: 'characters per word' },
  sentenceLengthVariance: { factor: 20, unit: 'words of sentence-length variation' },
};

/** One feedback line for a single deviating feature — plain real-world units where a known scale exists, raw value otherwise. */
function describeDeviation(d: FeatureDeviation): string {
  const scale = FEATURE_UNIT_SCALE[d.feature];
  if (scale) {
    const draftReal = d.draftValue * scale.factor;
    const writerReal = d.writerMean * scale.factor;
    const direction = draftReal > writerReal ? 'shorter/tighter' : 'longer/fuller';
    return (
      `    - ${d.feature}: this draft averages ${draftReal.toFixed(1)} ${scale.unit}; your own typical average is ` +
      `${writerReal.toFixed(1)} ${scale.unit} (${d.sigma!.toFixed(2)} sigma off) — write ${direction} to close the gap.`
    );
  }
  return `    - ${d.feature}: this draft is ${d.draftValue.toFixed(3)}, your own typical average is ${d.writerMean.toFixed(3)} (${d.sigma!.toFixed(2)} sigma off)`;
}

/**
 * Builds the editor-guidance section (ZIN-5217). Emitted LAST so the
 * model sees the auto-detected cadence/threshold/voice-drift signals
 * first, then the human review on top — the human review is the
 * explicit ask and supersedes the auto-detector when they conflict.
 *
 * Why explicit "follow the editor's guidance" wording: without it, a
 * model that was just told "your sentences are too long" might
 * follow that rule literally and ignore the editor's "lead with a
 * punchier first sentence" because the two are in tension. The
 * priority statement makes the contract unambiguous and load-bearing.
 *
 * Returns null when guidance is absent (caller skips the section).
 */
function buildEditorGuidanceSection(guidance: EditorGuidance): string {
  const catList =
    guidance.flaggedCategories.length > 0 ? guidance.flaggedCategories.join(', ') : '(none flagged)';
  const noteLine = guidance.note ? `\n- Editor's note: ${guidance.note}` : '';
  return [
    "EDITOR GUIDANCE (from the editor's review of the previous draft):",
    `- Flagged categories: ${catList}`,
    `- Voice verdict: ${guidance.voiceVerdict}${noteLine}`,
    'Apply this guidance as an explicit constraint when revising. If it',
    "conflicts with the auto-detected feedback above, FOLLOW THE EDITOR'S",
    'GUIDANCE — the human review supersedes the auto-detector heuristics.',
  ].join('\n');
}

/**
 * Turns a failed ThresholdVerdict (and, since EQ-CE-12's drift signal
 * is meant to feed EQ-CE-13's critic loop — see the design note in
 * DraftArticleUseCase.run — an optional flagged VoiceMatchResult) into
 * the real, specific text handed to LlmPort.reviseArticle — named
 * categories/metrics/features and actual numbers, not a generic
 * "please improve" checklist. Pure/testable on purpose: this is
 * exactly the kind of prompt-construction logic worth unit-testing
 * directly against real score/voice-match shapes.
 *
 * `verdict`/`threshold` are null on a site with no calibrated EQ
 * threshold yet — the EQ-related feedback is skipped in that case, but
 * voice-drift feedback still applies: a drift-flagged draft must be
 * rewritable even before a site has ever been calibrated.
 */
export function buildRewriteFeedback(
  score: ArticleScore,
  verdict: ThresholdVerdict | null,
  threshold: SiteThreshold | null,
  voiceMatch?: VoiceMatchResult | null,
  editorGuidance?: EditorGuidance,
): string {
  const lines: string[] = [];

  // Cadence pass-bar feedback (Ticket 5) — emitted FIRST so the model
  // sees the hard structural rules it MUST fix before anything else. The
  // pass-bar failure clamps overallScore to 0 (see Ticket 3), so failing
  // here is the most severe state — should be the loudest signal in the
  // feedback.
  const passBarSection = buildPassBarSection(score.passBarResult);
  if (passBarSection) lines.push(passBarSection);

  if (verdict && threshold) {
    if (!verdict.overallPassed) {
      lines.push(`Overall score ${score.overallScore.toFixed(1)}/100 is below the required ${threshold.overallThreshold.toFixed(1)}.`);
    }

    for (const category of verdict.failedCategories) {
      const categoryScore = score.categoryScores[category];
      const floor = threshold.categoryFloors[category];
      const weakest = score.metrics
        .filter((m) => m.category === category)
        .sort((a, b) => a.normalizedScore - b.normalizedScore || a.name.localeCompare(b.name))
        .slice(0, WEAKEST_METRICS_PER_CATEGORY);
      const metricLines = weakest.map((m) => `    - ${m.name}: scored ${m.normalizedScore.toFixed(1)}/100 (raw value ${m.rawValue.toFixed(2)})`);
      lines.push(
        `${category} scored ${categoryScore.toFixed(1)}/100, below the required floor of ${floor.toFixed(1)}. Weakest metrics in this category:`,
        ...metricLines,
      );
    }
  }

  // driftStatus 'flagged' is only ever set alongside a real distanceSigma (see
  // scoreVoiceMatchVector) — guarded here anyway rather than asserted, so a future
  // refactor that breaks that invariant degrades to "omit the sigma line" instead of
  // a runtime crash on a non-null assertion.
  if (voiceMatch?.driftStatus === 'flagged' && voiceMatch.distanceSigma !== null) {
    const topFeatures = voiceMatch.topDeviations.filter((d) => d.sigma !== null).slice(0, TOP_DRIFT_FEATURES_FOR_FEEDBACK);
    const featureLines = topFeatures.map(describeDeviation);
    lines.push(
      `Voice drift flagged: this draft reads ${voiceMatch.distanceSigma.toFixed(2)} standard deviations from your own typical ` +
        `writing pattern (similarity ${voiceMatch.similarity.toFixed(3)} to your average voice). Rewrite to bring it back toward ` +
        "your own norm, especially on these features — don't change the facts or sources, just the style:",
      ...featureLines,
    );
  }

  // ZIN-5217: editor-submitted feedback, emitted LAST so the auto-detected
  // signals above remain visible, but the editor's review is the explicit
  // ask. The section's "supersedes auto-detector" wording makes the
  // priority load-bearing — without it, models tend to default to the
  // mechanical rules over the human ask.
  if (editorGuidance) {
    lines.push(buildEditorGuidanceSection(editorGuidance));
  }

  return lines.join('\n');
}


/**
 * Batch B4 (em_dash_density): quotes up to five offending sentences so the
 * model sees exactly which sentences to rewrite, alongside the pass-bar
 * reason (which carries the density number and the cap). Only emitted when
 * the pass-bar is failing on em_dash_density. Quoted sentences pass through
 * stripEmDashesForPrompt — no em-dashes in model-facing feedback.
 */
export function buildEmDashFeedback(
  densityPer200Words: number,
  cap: number,
  offendingSentences: readonly string[],
): string {
  const lines = [
    `EM-DASH DENSITY (mechanical check, failed): ${densityPer200Words.toFixed(1)} em-dashes per 200 words against a hard cap of ${cap}.`,
    'Rewrite the sentences below without em-dashes: use commas, a period split, or "and" instead. Em-dashes used as appositive-set-off punctuation are the specific tell.',
  ];
  for (const sentence of offendingSentences) {
    lines.push(`- "${stripEmDashesForPrompt(sentence)}"`);
  }
  return lines.join('\n');
}

/**
 * Batch B4 (external_link_count): names the shortfall against
 * MIN_EXTERNAL_LINKS and says what counts as a fix. The model may only link
 * pages this session actually retrieved — the deterministic grounding check
 * flags invented URLs, so the feedback points that constraint out up front.
 */
export function buildExternalLinksFeedback(count: number, target: number): string {
  return [
    `EXTERNAL LINKS (mechanical check, failed): ${count} external link(s) in the body, target at least ${target}.`,
    'Add links to the sources you retrieved, at the phrase a human editor would link: the source name or the claim it supports. The primary source and one directly relevant further read are the usual candidates. Never construct or guess a URL — an unretrieved link fails a mechanical check and counts against the draft.',
  ].join('\n');
}

/** Max numbered items in one evidence-consistency feedback block. */
const MAX_EVIDENCE_FEEDBACK_ITEMS = 8;
/** Max chars of a quoted span inside an evidence-consistency item. */
const EVIDENCE_QUOTE_MAX_CHARS = 120;

/**
 * Batch B4: turns the deterministic evidence-grounding and consistency-check
 * findings (previously report-only warnings appended to the job) into
 * numbered revise-feedback items, so a draft that is about to be revised
 * anyway gets told exactly which numbers/links/quotes are unmoored. Returns
 * null when both checks are clean (or there was nothing to check against).
 * Feedback-only: neither check extends the revise loop on its own.
 */
export function buildEvidenceConsistencyFeedback(
  grounding: EvidenceGroundingResult,
  consistency: ConsistencyCheckResult,
): string | null {
  const items: string[] = [];
  for (const n of grounding.numbers.unsupportedNumbers) {
    items.push(
      `The number "${n}" appears in no retrieved source snippet. Verify it against a retrieved source, mark it as derived from retrieved figures, or remove it.`,
    );
  }
  for (const url of grounding.citations.unverifiedUrls) {
    items.push(
      `The link ${url} was never retrieved in this session. Replace it with a retrieved source URL or remove it — unretrieved links are treated as fabricated.`,
    );
  }
  for (const token of consistency.unledgeredNumerals) {
    items.push(
      `The number/date "${token}" is in neither the claim ledger nor the retrieved evidence. Support it or cut it.`,
    );
  }
  for (const quote of consistency.unverifiedQuotes) {
    const shown = stripEmDashesForPrompt(quote).slice(0, EVIDENCE_QUOTE_MAX_CHARS);
    items.push(
      `The quote "${shown}" does not appear verbatim in any retrieved source. Quote the source exactly, attribute it, or drop the quotation marks.`,
    );
  }
  for (const link of consistency.unretrievedLinks) {
    items.push(`The link ${link} is not in the retrieved evidence set. Replace it with a retrieved URL or remove it.`);
  }
  for (const drift of consistency.leadClosingDrift) {
    const which = drift.startsWith('lead:') ? 'lead' : 'closing';
    const token = drift.replace(/^(lead|closing):\s*/, '');
    items.push(
      `The number "${token}" appears only in the ${which}, nowhere else in the body. Make the body state it, or fix the ${which} so it does not promise what the body does not say.`,
    );
  }
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_EVIDENCE_FEEDBACK_ITEMS);
  return [
    'EVIDENCE CONSISTENCY (deterministic checks against your retrieved research — fix each numbered item):',
    ...shown.map((s, i) => `${i + 1}. ${s}`),
    ...(items.length > MAX_EVIDENCE_FEEDBACK_ITEMS
      ? [`...and ${items.length - MAX_EVIDENCE_FEEDBACK_ITEMS} more issue(s).`]
      : []),
  ].join('\n');
}

/** Max named missing subtopics in one SEO-coverage feedback block. */
const MAX_MISSING_SUBTOPICS_IN_FEEDBACK = 6;

/**
 * Mechanism A input: what the revise pass needs to close the SEO coverage
 * gap. `metrics` is the run's SEO-category coverage metrics (query
 * placement, density) so the feedback can name the specific placement
 * misses alongside the subtopic list.
 */
export interface SeoCoverageFeedbackInput {
  readonly targetQuery: string;
  readonly coverageScore: number;
  readonly missingSubtopics: readonly string[];
  readonly metrics: readonly { readonly name: string; readonly normalizedScore: number }[];
  /** Secondary keywords whose content terms do not all appear in the draft (Mechanism A2) — named so the revise can close the gap. */
  readonly missingSecondaryKeywords?: readonly string[];
}

/**
 * Mechanism A: turns a below-floor serp_subtopic_coverage (and any query
 * placement misses) into the concrete revise block — the NAMED subtopics
 * the ranking pages cover that this draft doesn't, and which placement
 * checks failed. Named lists, not "improve your SEO": the model can only
 * close a gap it can see. Returns null-safe text; the caller only invokes
 * it when seoShort fired, so the coverage line always renders.
 */
export function buildSeoCoverageFeedback(input: SeoCoverageFeedbackInput): string {
  const lines: string[] = [
    `SEO COVERAGE (mechanical check against the live search results for "${input.targetQuery}", failed): ` +
      `the draft covers ${input.coverageScore.toFixed(0)}/100 of the consensus subtopics the ranking pages carry.`,
  ];

  if (input.missingSubtopics.length > 0) {
    const shown = input.missingSubtopics.slice(0, MAX_MISSING_SUBTOPICS_IN_FEEDBACK);
    lines.push(
      'Subtopics the ranking pages cover that this draft does not — add a genuine section for each (or fold the fact into an existing one); do NOT pad:',
      ...shown.map((s) => `- ${s}`),
      ...(input.missingSubtopics.length > MAX_MISSING_SUBTOPICS_IN_FEEDBACK
        ? [`...and ${input.missingSubtopics.length - MAX_MISSING_SUBTOPICS_IN_FEEDBACK} more.`]
        : []),
    );
  } else if (input.metrics.length > 0) {
    // No landscape subtopics to name (query-only mode) — fall back to the
    // placement metrics that are still missing.
    const missed = input.metrics.filter((m) => m.normalizedScore < 100).map((m) => m.name);
    if (missed.length > 0) lines.push(`Placement checks still failing: ${missed.join(', ')}.`);
  }

  const placement = input.metrics.find((m) => m.name === 'query_in_title');
  if (placement && placement.normalizedScore < 100) {
    lines.push(`The exact query (or a natural variant) must appear in the title — currently it does not.`);
  }

  const missingSecondaries = input.missingSecondaryKeywords ?? [];
  if (missingSecondaries.length > 0) {
    lines.push(
      'Supporting keywords not yet present in the draft — work each in naturally, once, where it genuinely fits (not stuffed):',
      ...missingSecondaries.map((q) => `- ${q}`),
    );
  }
  return lines.join('\n');
}
