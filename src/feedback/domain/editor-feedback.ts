/**
 * The structured editor-feedback categories. Originally the 7 from the P5
 * AC (EQ-CE-16); Mechanism A added 'seo' (8th) so an editor's ranking
 * concern ("this won't rank", "missing what the top results cover") can
 * feed per-writer recalibration of the SEO category weight — previously
 * a known gap (see feedback-category-mapping.ts). Kept as a const tuple,
 * not a bare string union, so FEEDBACK_CATEGORIES can double as the
 * runtime validation list (see isFeedbackCategory) — one definition, not
 * two that can drift apart.
 */
export const FEEDBACK_CATEGORIES = [
  'tone',
  'structure',
  'missingAngle',
  'factual',
  'sourceQuality',
  'offBrand',
  'length',
  'seo',
] as const;

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export function isFeedbackCategory(value: string): value is FeedbackCategory {
  return (FEEDBACK_CATEGORIES as readonly string[]).includes(value);
}

/**
 * The separate "pass-the-voice" signal from the P5 AC — deliberately
 * not one of the 7 categories above. This is the editor's direct call
 * on whether a draft sounds like the assigned writer, independent of
 * any other quality concern, and is the one field intended to be
 * compared against this codebase's own automated voice-drift verdict
 * (see persona/domain/voice-match.ts) as a real accuracy check on that
 * detector — not just logged for its own sake.
 */
export type VoiceVerdict = 'pass' | 'fail';

export interface EditorFeedback {
  readonly id: string;
  /** The Calliope blog the writer belongs to — feedback is partitioned per blog (and so per tenant). */
  readonly blogId: string;
  /** The Calliope article id this feedback is about (from `eq-ce ship`'s output). */
  readonly draftUuid: string;
  readonly writerSlug: string;
  /** Categories the editor actually raised a concern on — absence means "no concern raised," not "explicitly fine." */
  readonly flaggedCategories: FeedbackCategory[];
  readonly voiceVerdict: VoiceVerdict;
  readonly note?: string;
  /** Free text, not an authenticated identity — this PoC has no reviewer login system. */
  readonly reviewer?: string;
  readonly submittedAt: string;
}

export interface WriterFeedbackSummary {
  readonly blogId: string;
  readonly writerSlug: string;
  readonly totalSubmissions: number;
  readonly categoryConcernCounts: Record<FeedbackCategory, number>;
  readonly voicePassCount: number;
  readonly voiceFailCount: number;
  /** null (not 0) when there's no feedback yet — a real 0% pass rate and "no data" must stay distinguishable. */
  readonly voicePassRate: number | null;
  readonly recentNotes: Array<{ submittedAt: string; note: string }>;
}
