import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { CalliopeModule } from '../calliope/calliope.module';
import { WriterDirectoryModule } from '../writer-directory/writer-directory.module';
import { DraftingModule } from '../drafting/drafting.module';
import { CONTENT_PUBLISH_PORT } from './domain/ports/content-publish.port';
import { CalliopePublishAdapter } from './infrastructure/calliope/calliope-publish.adapter';
import { GeneratedArticleRecorder } from './infrastructure/prisma-generated-article.recorder';
import { ShipFolderStore } from './infrastructure/ship-folder/ship-folder.store';
import { PublishDraftUseCase } from './application/use-cases/publish-draft.use-case';
import { PublishDraftResolver } from './presentation/publish-draft.resolver';

/**
 * Hands a finished, COMPLETED draft job off to its blog on Calliope as an
 * Article. Deliberately depends on DraftingModule (to read a job's final
 * title/body/metadata via DraftArticleUseCase.status) and
 * WriterDirectoryModule (author resolution) rather than re-accepting raw
 * article fields — only something that went through the full EQ pipeline
 * can be published, not arbitrary caller-supplied text.
 */
@Module({
  imports: [AppConfigModule, CalliopeModule, WriterDirectoryModule, DraftingModule],
  providers: [
    { provide: CONTENT_PUBLISH_PORT, useClass: CalliopePublishAdapter },
    GeneratedArticleRecorder,
    ShipFolderStore,
    PublishDraftUseCase,
    PublishDraftResolver,
  ],
  exports: [PublishDraftUseCase, CONTENT_PUBLISH_PORT],
})
export class PublishingModule {}
