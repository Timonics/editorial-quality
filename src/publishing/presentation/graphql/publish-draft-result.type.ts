import { Field, GraphQLISODateTime, ObjectType } from '@nestjs/graphql';

@ObjectType({
  description:
    'Result of writing a draft into Calliope and reading it back to verify the write landed exactly. ' +
    'readBackMatched: false means a real discrepancy was found — see mismatches.',
})
export class PublishDraftResultType {
  @Field({ description: 'The Calliope article id — open it in the blog\'s CMS to review.' })
  articleId!: string;

  @Field({ description: 'What the ship requested: true = PUBLISHED, false = DRAFT. Whether Calliope holds that is readBackMatched\'s job.' })
  requestedPublished!: boolean;

  @Field(() => Boolean)
  readBackMatched!: boolean;

  @Field(() => [String], { description: 'Empty when readBackMatched is true. Never silently empty on a real mismatch.' })
  mismatches!: string[];

  @Field(() => [String], { description: 'Auto-fixes applied at ship time (excerpt derived, tags created, slug normalized, ...).' })
  warnings!: string[];

  @Field(() => String, { nullable: true, description: 'The exact JSON create-article body sent to Calliope. For operator inspection.' })
  payload!: string | null;

  @Field(() => GraphQLISODateTime, { nullable: true, description: 'When the payload was sent (ISO 8601), for correlating with server logs.' })
  payloadSentAt!: Date | null;
}
