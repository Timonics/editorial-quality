import { Field, InputType, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { VoiceMatchType } from './voice-match.type';
import { DraftMetadataType } from './draft-metadata.type';
import { ArticleScoreType } from '../../../scoring/presentation/graphql/article-score.type';
import { TokenUsageType } from './token-usage.type';
import { FEEDBACK_CATEGORIES } from '../../../feedback/domain/editor-feedback';

/**
 * ZIN-5219: input shape that flows from a prior `submitEditorFeedback`
 * submission into a fresh `startDraftArticle` mutation, so the editor's
 * review gets attached to the next revise-loop pass on that draft.
 *
 * Why this lives in the drafting module, not the feedback module:
 * `EditorFeedbackType` is feedback's per-submission record (an audit
 * trail); this is the action shape that gets passed to the rewrite loop.
 * Same 3 signals, different lifetime. Keep the editor review (audit) and
 * the rebuild action (operational) as separate concerns — coupling them
 * in the same file would mean the feedback resolver owns the drafting
 * mutation's input, which it doesn't.
 */
@InputType({
  description:
    'Editor-submitted feedback to feed into the next rewrite-loop pass. ' +
    'Pairs with `submitEditorFeedback` (which records the audit trail) — ' +
    'this is the action shape passed to `startDraftArticle` to apply the review.',
})
export class EditorGuidanceInputType {
  @Field(() => [String], {
    defaultValue: [],
    description:
      `Which of [${FEEDBACK_CATEGORIES.join(', ')}] the editor flagged a concern on. ` +
      'Passed through to buildRewriteFeedback as the EDITOR GUIDANCE section.',
  })
  flaggedCategories!: string[];

  @Field({
    description:
      '"pass" or "fail" — does this draft sound like the assigned writer. ' +
      'Passed through verbatim into the EDITOR GUIDANCE section.',
  })
  voiceVerdict!: string;

  @Field({ nullable: true, description: "Editor's free-text observation. Optional but recommended — the LLM treats it as an explicit constraint." })
  note?: string;
}


export enum DraftJobStatus {
  PENDING = 'PENDING',
  RESEARCHING = 'RESEARCHING',
  DRAFTING = 'DRAFTING',
  SCORING = 'SCORING',
  REVISING = 'REVISING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}
registerEnumType(DraftJobStatus, {
  name: 'DraftJobStatus',
  description:
    'PENDING: queued. RESEARCHING: web-searching the topic for grounding facts. DRAFTING: LLM is writing, ' +
    'conditioned on the writer\'s persona. SCORING: running the 18-metric EQ engine. REVISING: rewriting a ' +
    'draft that failed the EQ threshold (up to 3 times, see rewriteCount). COMPLETED: body field is populated. ' +
    'FAILED: see errorMessage.',
});

@ObjectType({
  description: 'Final verbatim-overlap verdict against the retrieved research evidence. passed=false means the shipped body still copies from a source and must not publish without rewording.',
})
export class DraftPlagiarismType {
  @Field({ description: 'True when no verbatim overlap with retrieved evidence was detected.' })
  passed!: boolean;

  @Field(() => Int, { description: 'Number of copied passages detected (0 when passed).' })
  spans!: number;
}

@ObjectType({
  description: 'One entry of a draft job\'s live pipeline log — timestamped, level-colored in dashboards.',
})
export class DraftJobLogEntryType {
  @Field({ description: 'ISO timestamp of the entry.' })
  at!: string;

  @Field({ description: "'info' | 'warn' | 'error'." })
  level!: string;

  @Field()
  message!: string;
}

@ObjectType({
  description:
    'A drafting job: draftArticle starts one and returns immediately (drafting involves web search + an ' +
    'LLM call, both too slow for a synchronous mutation); poll draftStatus with the returned jobId.',
})
export class DraftJobType {
  @Field({ description: 'Opaque id to pass to draftStatus.' })
  jobId!: string;

  @Field(() => DraftJobStatus)
  status!: DraftJobStatus;

  @Field(() => String, { nullable: true, description: "The article's headline. Set only once status is COMPLETED." })
  title!: string | null;

  @Field(() => String, { nullable: true, description: 'A short teaser summary, distinct from the opening paragraph. Set only once status is COMPLETED.' })
  excerpt!: string | null;

  @Field(() => String, { nullable: true, description: 'The drafted article text, styled in the target writer\'s persona. Set only once status is COMPLETED.' })
  body!: string | null;

  @Field(() => DraftMetadataType, { nullable: true, description: 'SEO metadata. Set only once status is COMPLETED.' })
  metadata!: DraftMetadataType | null;

  @Field(() => String, { nullable: true, description: 'Set only when status is FAILED.' })
  errorMessage!: string | null;

  @Field(() => [String], {
    description: 'Real URLs Claude\'s web search actually surfaced while researching the topic — empty if it found none, never fabricated.',
  })
  sources!: string[];

  @Field(() => String, {
    nullable: true,
    description: 'Set when a non-fatal supplementary step (e.g. the live SERP measurement) failed, or something an editor should know (e.g. a persona-collapse flag), but drafting proceeded anyway.',
  })
  warning!: string | null;

  @Field(() => VoiceMatchType, {
    nullable: true,
    description: "How closely the completed draft matches the writer's own voice, and whether it drifted. Set only once status is COMPLETED.",
  })
  voiceMatch!: VoiceMatchType | null;

  @Field(() => [VoiceMatchType], {
    description:
      'One voice-match result per attempt (index 0 = the original draft, before any rewrite) — the drift trend ' +
      'across the rewrite loop, not just the final verdict.',
  })
  voiceMatchHistory!: VoiceMatchType[];

  @Field(() => ArticleScoreType, {
    nullable: true,
    description: 'The FINAL EQ score (P3), after any rewrites. Set only once status is COMPLETED.',
  })
  score!: ArticleScoreType | null;

  @Field(() => [ArticleScoreType], {
    description:
      'One score per attempt (index 0 = the original draft, before any rewrite) — transparency into what the ' +
      'rewrite loop actually did, not just the final number.',
  })
  scoreHistory!: ArticleScoreType[];

  @Field(() => Int, { description: 'How many rewrite passes actually ran (0-3). 0 means the first draft already cleared the threshold, or no threshold was calibrated for this site yet.' })
  rewriteCount!: number;

  @Field(() => Int, {
    description:
      'How many times a hard pipeline step (LLM draft, EQ scoring, LLM revise) was restarted after a transient failure (never-fail batches B2/B3). Fault-tolerance restarts, distinct from rewriteCount.',
  })
  restartCount!: number;

  @Field(() => TokenUsageType, { description: 'Real token usage summed across every LLM call this job made (P4 cost benchmarking).' })
  usage!: TokenUsageType;

  @Field(() => String, { nullable: true, description: "Short identifier for the active sub-phase within status — e.g. 'llm-drafting', 'eq-scoring', 'rewriting'. Null until DraftArticleUseCase emits the first transition." })
  currentPhase!: string | null;

  @Field(() => String, { nullable: true, description: "One-line human-readable detail for the current sub-phase — e.g. 'drafting for jane-doe on example.com'. Null when the phase has no extra detail to convey." })
  phaseDetail!: string | null;

  @Field(() => Number, { nullable: true, description: 'Epoch-ms timestamp when the current phase began. Lets the caller render a per-phase wall-clock timer. Null until the first transition.' })
  phaseStartedAt!: number | null;

  @Field(() => DraftPlagiarismType, {
    nullable: true,
    description: 'Final plagiarism verdict (verbatim overlap with retrieved evidence). Set only once status is COMPLETED.',
  })
  plagiarism!: DraftPlagiarismType | null;

  @Field(() => [String], {
    description:
      "Ship-stopper flags the caller can filter on. Non-empty means a deterministic check says this draft " +
      "must NOT auto-publish: 'research-collapse' (zero source evidence retrieved, rewrite loop skipped) or " +
      "'plagiarism-fail' (shipped attempt still copies from a source). Empty = no deterministic ship-stopper.",
  })
  holds!: string[];

  // Sentinel review: these four fields are declared required on the
  // DraftJob interface (draft-job.store.ts) and initialized to null
  // in the store's default factory, but they were missing from the
  // GraphQL ObjectType. The resolver placeholder now mirrors the
  // factory so they're always present (and explicitly null) before
  // the first transition. Without these, a dashboard reading
  // job.writerSlug / site / topic / completedAt before the runner
  // picks the job up sees `undefined` instead of the documented
  // `null`.
  @Field(() => String, { nullable: true, description: "Writer slug this job is for (echoes the startDraftArticle arg). Null until the runner picks the job up." })
  writerSlug!: string | null;

  @Field(() => String, { nullable: true, description: 'Target site identifier (echoes the startDraftArticle arg). Null until the runner picks the job up.' })
  site!: string | null;

  @Field(() => String, { nullable: true, description: 'Article topic (echoes the startDraftArticle arg). Null until the runner picks the job up.' })
  topic!: string | null;

  @Field(() => String, { nullable: true, description: 'Target search query this draft should rank for (echoes the startDraftArticle arg). Null for a plain topic-driven draft — no SERP landscape measured, no SEO coverage metrics scored.' })
  targetQuery!: string | null;

  @Field(() => [String], { description: 'Supporting keywords for the target query (echoes the startDraftArticle arg, normalized: trimmed, deduped, primary removed, capped at 5). Empty for single-keyword / plain drafts.' })
  secondaryQueries!: string[];

  @Field(() => String, { nullable: true, description: 'The blog this draft is for (echoes the startDraftArticle arg); the publish step writes to it. Null only for jobs started outside the API (the eq-ce CLI).' })
  blogUuid!: string | null;

  @Field(() => String, { nullable: true, description: 'Epoch-ms timestamp when the job reached a terminal state (COMPLETED or FAILED). Null while the job is in flight.' })
  completedAt!: string | null;

  @Field(() => Number, { description: 'Epoch-ms timestamp when the job was created. The draftJobs listing sorts newest-first on this.' })
  startedAt!: number;

  @Field(() => [DraftJobLogEntryType], {
    description:
      "The job's live pipeline log, oldest-first: every phase transition, score-vs-threshold verdict, rewrite " +
      'decision, restart and warning as it happened. In-memory like the job itself (lost on process restart), ' +
      'capped at the newest 500 entries.',
  })
  log!: DraftJobLogEntryType[];
}
