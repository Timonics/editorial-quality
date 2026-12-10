import { Field, Int, ObjectType } from '@nestjs/graphql';
import { StyleVectorType } from './style-vector.type';
import { VoiceTargetsType } from './voice-targets.type';

@ObjectType({ description: "A single writer's computed voice/persona profile, ready to condition an LLM drafting prompt." })
export class WriterPersonaType {
  @Field({ description: "The writer handle this query was called with (Calliope author id or name slug)." })
  writerSlug!: string;

  @Field(() => String, { nullable: true, description: "The writer's display name on the blog, if set." })
  writerName!: string | null;

  @Field(() => Int, { description: 'How many of the writer\'s sampled articles passed the per-article editorial filter and were included in this persona.' })
  articleCount!: number;

  @Field(() => StyleVectorType, { description: "The writer's raw 18-feature style vector, un-normalized (no population to normalize against for a single writer). Trimmed-mean aggregated: one atypical article cannot drag the writer's average voice." })
  styleVector!: StyleVectorType;

  @Field({ description: 'A natural-language brief describing this voice (e.g. "writes short, punchy sentences; rarely hedges claims") — the form an LLM prompt should actually consume, not the raw numbers.' })
  description!: string;

  @Field(() => VoiceTargetsType, { description: "The writer's measured raw-unit voice targets (words per sentence, rates per 200 words) — the numbers the drafting prompt's MEASURED VOICE TARGETS block renders." })
  voiceTargets!: VoiceTargetsType;

  @Field({ description: "How firmly the persona's numbers can be trusted, from the filtered sample size: high (>=15 articles), medium (8-14), low (<8). A thin persona is real but directional — treat its targets as approximate." })
  confidence!: string;
}
