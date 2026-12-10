import { Field, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'SEO metadata the LLM generated alongside the article body.' })
export class DraftMetadataType {
  @Field({ description: 'Search-engine meta description.' })
  metaDescription!: string;

  @Field(() => [String])
  tags!: string[];
}
