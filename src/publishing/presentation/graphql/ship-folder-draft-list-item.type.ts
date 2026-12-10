import { Field, Float, ObjectType } from '@nestjs/graphql';

/**
 * One row of the "Ship from folder" panel: a reviewed draft sitting in
 * `~/.eq-ce/ship/<jobId>.md`, listed newest-first by file mtime.
 */
@ObjectType({
  description: 'A reviewed draft in the ~/.eq-ce/ship folder (panel list row, no body).',
})
export class ShipFolderDraftListItemType {
  @Field(() => String, { description: 'The original draft job uuid (== the file name).' })
  jobId!: string;

  @Field(() => String, { nullable: true, description: 'Draft status from the file frontmatter (COMPLETED/FAILED/…).' })
  status!: string | null;

  @Field(() => String, { nullable: true, description: 'Writer slug the draft was written in.' })
  writerSlug!: string | null;

  @Field(() => String, { nullable: true, description: 'Article title (frontmatter, H1 fallback).' })
  title!: string | null;

  @Field(() => String, { nullable: true, description: 'Article excerpt when present.' })
  excerpt!: string | null;

  @Field(() => Boolean, { description: 'Shippable only when COMPLETED — the dialog re-checks this gate.' })
  shippable!: boolean;

  @Field(() => Float, { description: 'File mtime (epoch millis) — the panel sorts newest first.' })
  updatedAt!: number;
}
