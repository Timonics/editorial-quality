import { Module } from '@nestjs/common';
import { LlmModule } from '../drafting/llm.module';
import { SERP_LANDSCAPE_BUILDER } from './domain/ports/serp-landscape.port';
import { SerpLandscapeBuilder } from './infrastructure/serp-landscape.builder';

/**
 * Mechanism A module: the measured SERP landscape used for deterministic
 * SEO coverage scoring. Imports LlmModule for WEB_SEARCH_PORT (SearXNG);
 * DraftingModule imports this and injects SERP_LANDSCAPE_BUILDER into
 * DraftArticleUseCase as an OPTIONAL dependency — unit tests construct
 * the use case without it, and a missing builder simply means "no
 * landscape" (the pipeline's enhancement-not-dependency rule).
 */
@Module({
  imports: [LlmModule],
  providers: [
    SerpLandscapeBuilder,
    { provide: SERP_LANDSCAPE_BUILDER, useExisting: SerpLandscapeBuilder },
  ],
  exports: [SERP_LANDSCAPE_BUILDER],
})
export class SeoModule {}
