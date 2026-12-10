import { Field, InputType, Int, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'A category or tag on a client\'s Calliope blog — a pick-list entry for the ship dialog.' })
export class BlogTaxonomyType {
  @Field({ description: 'The Calliope id to pass back (categoryId / tagIds).' })
  id!: string;

  @Field()
  name!: string;

  @Field()
  slug!: string;
}

@ObjectType({ description: 'A recent article on a client\'s Calliope blog (no body).' })
export class BlogArticleType {
  @Field()
  id!: string;

  @Field()
  title!: string;

  @Field()
  slug!: string;

  @Field(() => String, { nullable: true })
  excerpt!: string | null;

  @Field({ description: 'DRAFT, PUBLISHED or ARCHIVED.' })
  status!: string;

  @Field(() => String, { nullable: true })
  publishedAt!: string | null;

  @Field(() => String, { nullable: true })
  categoryId!: string | null;

  @Field(() => [String], { description: 'Tag names.' })
  tags!: string[];
}

@InputType({
  description:
    'The cover image as a plain image URL. A draft needs only the url; publishing needs url, alt, width and height ' +
    '(Calliope refuses to publish without them).',
})
export class CoverImageInputType {
  @Field({ description: 'Absolute http(s) URL of the image.' })
  url!: string;

  @Field(() => String, { nullable: true, description: 'Alt text (required to publish).' })
  alt?: string;

  @Field(() => String, { nullable: true })
  caption?: string;

  @Field(() => String, { nullable: true, description: 'Image credit, e.g. the photographer or agency.' })
  credit?: string;

  @Field(() => Int, { nullable: true, description: 'Width in pixels (required to publish).' })
  width?: number;

  @Field(() => Int, { nullable: true, description: 'Height in pixels (required to publish).' })
  height?: number;
}

@InputType({ description: 'Draft fields for the ship-payload preview — same shape the ship dialog prefills from a job or folder file.' })
export class PublishPreviewDraftInput {
  @Field({ description: 'The writer: a Calliope author id, or the author\'s name as a slug.' })
  writerSlug!: string;

  @Field()
  title!: string;

  @Field()
  excerpt!: string;

  @Field({ description: 'Markdown body — converted to Calliope content blocks exactly as a real ship does.' })
  body!: string;

  @Field()
  metaDescription!: string;

  @Field(() => [String])
  tags!: string[];
}

@ObjectType({ description: 'What a ship WOULD send to Calliope, before it sends it. Nothing is written (no tags are created).' })
export class PublishPreviewType {
  @Field({ description: 'The JSON create-article body, exactly as a ship would send it.' })
  payload!: string;

  @Field(() => [String], { description: 'Assembly warnings (excerpt fallback, tags that would be created, cover image incomplete, ...).' })
  warnings!: string[];
}
