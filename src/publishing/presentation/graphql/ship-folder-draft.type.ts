import { Field, ObjectType } from '@nestjs/graphql';

/**
 * Full parse of one ship-folder file — prefill payload for the Ship to
 * ship-to-blog dialog when the source is the folder rather than a live job. Field
 * names deliberately mirror draftStatus's shape (status/title/excerpt/
 * body/metadata) so the dialog can treat both sources uniformly.
 */
@ObjectType({
  description: 'Full reviewed draft parsed from ~/.eq-ce/ship/<jobId>.md — the ship dialog prefill for folder sources.',
})
export class ShipFolderDraftType {
  @Field(() => String, { description: 'The original draft job uuid (== the file name).' })
  jobId!: string;

  // Sentinel review: the parser can return status: null when the
  // frontmatter has no status: line (legacy or hand-written drafts).
  // Match the nullable contract that the parser and ship-folder-draft-
  // list-item.type.ts already use, so a legacy .md doesn't 500 the
  // ship panel on serialization.
  @Field(() => String, { nullable: true, description: 'Draft status from the frontmatter — the ship gate requires COMPLETED. Null when the file has no status: line.' })
  status!: string | null;

  @Field(() => String, { nullable: true, description: 'Writer slug the draft was written in (required to ship).' })
  writerSlug!: string | null;

  @Field(() => String, { nullable: true, description: 'Article title (frontmatter, H1 fallback).' })
  title!: string | null;

  @Field(() => String, { nullable: true, description: 'Article excerpt when present.' })
  excerpt!: string | null;

  @Field(() => String, { nullable: true, description: 'SEO meta description when present.' })
  metaDescription!: string | null;

  @Field(() => [String], { description: 'Draft tags (empty when the frontmatter has none).' })
  tags!: readonly string[];

  @Field(() => String, { description: 'Markdown body verbatim (still opens with the # title heading).' })
  body!: string;
}
