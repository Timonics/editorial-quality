import { Field, Float, ObjectType } from '@nestjs/graphql';

@ObjectType({
  description:
    "One style feature (see StyleVectorType) where this draft deviated most from the writer's own historical " +
    'average — the "why" behind the driftStatus verdict.',
})
export class FeatureDeviationType {
  @Field({ description: 'The style-vector feature name, e.g. "hedgingDensity".' })
  feature!: string;

  @Field(() => Float)
  draftValue!: number;

  @Field(() => Float, { description: "This writer's own average value for this feature, across their sampled articles." })
  writerMean!: number;

  @Field(() => Float, {
    nullable: true,
    description:
      "How many of the writer's own standard deviations away the draft's value is on this feature. " +
      'null if the writer had too few sampled articles to estimate a meaningful stddev.',
  })
  sigma!: number | null;
}

@ObjectType({
  description:
    "Quantitative voice-match score for a completed draft against the writer it was drafted \"as\" (P2 bullets " +
    "2/3) — computed from the writer's OWN article-to-article variance, not a cross-writer comparison. " +
    'Set only once a draft job reaches COMPLETED.',
})
export class VoiceMatchType {
  @Field(() => Float, { description: '1.0 = identical direction to the writer\'s own average voice, 0.0 = orthogonal.' })
  similarity!: number;

  @Field(() => Float, {
    nullable: true,
    description:
      "How many standard deviations above this writer's own typical article-to-their-average distance the " +
      'draft sits. null when driftStatus is "insufficient_data".',
  })
  distanceSigma!: number | null;

  @Field({
    description:
      '"ok": within the writer\'s own natural variance. "flagged": a genuine statistical outlier relative to ' +
      'it — the draft strayed from this writer\'s voice. "insufficient_data": writer had too few sampled ' +
      'articles (< MIN_ARTICLES_FOR_DRIFT_CHECK) for a trustworthy verdict either way.',
  })
  driftStatus!: string;

  @Field(() => [FeatureDeviationType])
  topDeviations!: FeatureDeviationType[];
}
