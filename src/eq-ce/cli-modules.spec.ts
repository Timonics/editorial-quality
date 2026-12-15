import { Module, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LoggingModule } from '../logging/logging.module';
import { DraftingModule } from '../drafting/drafting.module';
import { PublishingModule } from '../publishing/publishing.module';
import { ScoringModule } from '../scoring/scoring.module';
import { PublishDraftUseCase } from '../publishing/application/use-cases/publish-draft.use-case';
import { DraftArticleUseCase } from '../drafting/application/use-cases/draft-article.use-case';
import { ManageClientConfigsUseCase } from '../client-configs/application/manage-client-configs.use-case';
import { ClientCliModule } from './client.command';

/**
 * The eq-ce CLI boots feature modules STANDALONE (without AppModule and its
 * global PrismaModule/AuthModule) — see the `@Module({ imports: [...] })` in
 * each *.command.ts. A provider that silently relies on something only
 * AppModule supplies breaks the CLI at boot, and with `logger: false` it dies
 * with exit 1 and no message. This compiles each CLI graph so that regression
 * fails CI instead.
 */
const cliGraphs: Array<[string, Type<unknown>[], Type<unknown>]> = [
  ['ship / ship-folder', [LoggingModule, PublishingModule], PublishDraftUseCase],
  ['draft', [LoggingModule, DraftingModule], DraftArticleUseCase],
  ['score / calibrate-threshold / recalibrate-weights', [LoggingModule, ScoringModule], ScoringModule],
  ['client-set / client-list', [ClientCliModule], ManageClientConfigsUseCase],
];

describe('eq-ce CLI module graphs boot standalone', () => {
  it.each(cliGraphs)('%s', async (_name, imports, probe) => {
    @Module({ imports })
    class CliModule {}
    const moduleRef = await Test.createTestingModule({ imports: [CliModule] }).compile();
    expect(moduleRef.get(probe, { strict: false })).toBeDefined();
    await moduleRef.close();
  });
});
