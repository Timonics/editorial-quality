import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { PersonaModule } from '../persona/persona.module';
import { ScoringModule } from '../scoring/scoring.module';
import { SeoModule } from '../seo/seo.module';
import { LlmModule } from './llm.module';
import { DraftJobStore } from './infrastructure/draft-job.store';
import { DraftArticleUseCase } from './application/use-cases/draft-article.use-case';
import { DraftingResolver } from './presentation/drafting.resolver';
import { DraftGateSiteThresholdUseCase } from '../scoring/application/use-cases/draft-gate-site-threshold.use-case';
import { DraftGatePersonaCollapseUseCase } from '../scoring/application/use-cases/draft-gate-persona-collapse.use-case';

@Module({
  imports: [AppConfigModule, PersonaModule, LlmModule, ScoringModule, SeoModule],
  providers: [
    DraftJobStore,
    DraftArticleUseCase,
    DraftGateSiteThresholdUseCase,
    DraftGatePersonaCollapseUseCase,
    DraftingResolver,
  ],
  // DraftArticleUseCase exported so publishing/ (P4's Calliope write-back) can read a
  // job's final title/body/metadata via .status(jobId) without duplicating the job store.
  exports: [DraftArticleUseCase],
})
export class DraftingModule {}
