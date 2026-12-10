import { Field, Float, InputType, Int, ObjectType } from '@nestjs/graphql';
import { FEEDBACK_CATEGORIES } from '../../domain/editor-feedback';

@ObjectType({ description: 'One editor review of a shipped draft — the 7 structured P5 categories plus the separate pass-the-voice call.' })
export class EditorFeedbackType {
  @Field()
  id!: string;

  @Field({ description: 'The Calliope blog the writer belongs to — feedback is kept per blog.' })
  blogId!: string;

  @Field()
  draftUuid!: string;

  @Field()
  writerSlug!: string;

  @Field(() => [String], { description: `Which of [${FEEDBACK_CATEGORIES.join(', ')}] the editor flagged a concern on.` })
  flaggedCategories!: string[];

  @Field({ description: '"pass" or "fail" — does this draft sound like the assigned writer.' })
  voiceVerdict!: string;

  @Field({ nullable: true })
  note?: string;

  @Field({ nullable: true, description: 'Who reviewed: as given, else the submitting Cerberus subject (user or app id).' })
  reviewer?: string;

  @Field()
  submittedAt!: string;
}

@InputType()
export class SubmitEditorFeedbackInputType {
  @Field({ description: "The client (one of your organization's) whose blog the writer belongs to." })
  clientKey!: string;

  @Field()
  draftUuid!: string;

  @Field()
  writerSlug!: string;

  @Field(() => [String], { defaultValue: [] })
  flaggedCategories!: string[];

  @Field()
  voiceVerdict!: string;

  @Field({ nullable: true })
  note?: string;

  @Field({ nullable: true })
  reviewer?: string;
}

@ObjectType({ description: "A writer's aggregated editor feedback — category concern counts, voice-pass rate, recent notes." })
export class CategoryConcernCountsType {
  @Field(() => Int) tone!: number;
  @Field(() => Int) structure!: number;
  @Field(() => Int) missingAngle!: number;
  @Field(() => Int) factual!: number;
  @Field(() => Int) sourceQuality!: number;
  @Field(() => Int) offBrand!: number;
  @Field(() => Int) length!: number;
}

@ObjectType()
export class RecentFeedbackNoteType {
  @Field()
  submittedAt!: string;

  @Field()
  note!: string;
}

@ObjectType()
export class WriterFeedbackSummaryType {
  @Field()
  blogId!: string;

  @Field()
  writerSlug!: string;

  @Field(() => Int)
  totalSubmissions!: number;

  @Field(() => CategoryConcernCountsType)
  categoryConcernCounts!: CategoryConcernCountsType;

  @Field(() => Int)
  voicePassCount!: number;

  @Field(() => Int)
  voiceFailCount!: number;

  @Field(() => Float, { nullable: true, description: 'null when there is no feedback yet — distinct from a real 0% pass rate.' })
  voicePassRate!: number | null;

  @Field(() => [RecentFeedbackNoteType])
  recentNotes!: Array<{ submittedAt: string; note: string }>;
}
