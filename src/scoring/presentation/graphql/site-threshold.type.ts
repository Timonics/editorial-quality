import { Field, Int, ObjectType } from '@nestjs/graphql';
import { CategoryScoresType } from './article-score.type';

@ObjectType({
  description:
    "A site's calibrated EQ quality bar, derived from a real sample of its own published articles — an " +
    'overall threshold AND a floor per category (a draft must clear both; one strong category cannot hide ' +
    'another one failing).',
})
export class SiteThresholdType {
  @Field()
  site!: string;

  @Field()
  overallThreshold!: number;

  @Field(() => CategoryScoresType, { description: 'Per-category minimum score — reusing the same 6-field shape as an article score.' })
  categoryFloors!: CategoryScoresType;

  @Field(() => Int, { description: 'How many real articles were sampled to derive this.' })
  sampleSize!: number;

  @Field()
  calibratedAt!: string;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'True when calibrated from a small sample (fewer than 15 usable articles): the percentile bar is noisy and ' +
      'should be re-derived as the site grows. Absent/null means a full-confidence calibration.',
  })
  lowConfidence?: boolean;
}
