import { Field, Int, ObjectType } from '@nestjs/graphql';
import { CategoryScoresType } from './article-score.type';

@ObjectType({
  description:
    "A writer's per-category EQ scoring weights (P5 / EQ-CE-16), derived from their accumulated editor feedback. " +
    'Equal weights (all 1) until the writer has been recalibrated at least once.',
})
export class WriterCategoryWeightsType {
  @Field({ description: 'The Calliope blog these weights belong to — weights are kept per blog.' })
  blogId!: string;

  @Field()
  writerSlug!: string;

  @Field(() => CategoryScoresType, { description: 'Reuses the same 6-field shape as an article score — here, relative weight per category.' })
  weights!: CategoryScoresType;

  @Field(() => Int)
  derivedFromSubmissions!: number;

  @Field()
  recalibratedAt!: string;
}
