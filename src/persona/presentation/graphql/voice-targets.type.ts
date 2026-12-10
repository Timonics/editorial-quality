import { Field, Float, ObjectType } from '@nestjs/graphql';

/**
 * The writer's measured voice targets in raw units — the numbers the
 * drafting prompt's MEASURED VOICE TARGETS block renders. Distinct from
 * StyleVectorType: those features are normalized/capped to [0,1]; these
 * are the real units (words per sentence, rates per 200 words).
 */
@ObjectType({ description: "A writer's measured raw-unit voice targets, computed from their filtered corpus sample (trimmed-mean aggregated)." })
export class VoiceTargetsType {
  @Field(() => Float, { description: 'Mean words per sentence.' })
  avgSentenceWords!: number;

  @Field(() => Float, { description: 'Mean words per paragraph.' })
  avgParagraphWords!: number;

  @Field(() => Float, { description: 'Contractions per 100 words.' })
  contractionsPer100Words!: number;

  @Field(() => Float, { description: 'Question marks per 200 words.' })
  questionsPer200Words!: number;

  @Field(() => Float, { description: 'Em-dashes per 200 words.' })
  emDashesPer200Words!: number;

  @Field(() => Float, { description: 'Parenthetical asides per 200 words.' })
  parentheticalsPer200Words!: number;

  @Field(() => Float, { description: 'Exclamation marks per 200 words.' })
  exclamationsPer200Words!: number;

  @Field(() => Float, { description: 'Hedging language per 200 words.' })
  hedgesPer200Words!: number;

  @Field(() => Float, { description: 'Superlatives per 200 words.' })
  superlativesPer200Words!: number;

  @Field(() => Float, { description: 'Numeral sequences per 200 words.' })
  numeralsPer200Words!: number;

  @Field(() => Float, { description: 'Reporting/attribution verbs per 200 words.' })
  attributionsPer200Words!: number;
}
