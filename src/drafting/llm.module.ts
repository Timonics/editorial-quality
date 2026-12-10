import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { AppConfigService } from '../config/app-config.service';
import { LLM_PORT, type LlmPort } from './domain/ports/llm.port';
import { UnsupportedLlmProviderError } from './domain/errors/llm.error';
import { WEB_SEARCH_PORT } from './domain/ports/web-search.port';
import { AnthropicLlmAdapter } from './infrastructure/llm/anthropic-llm.adapter';
import { SearxngSearchAdapter } from './infrastructure/search/searxng-search.adapter';

/**
 * Every registered LlmPort implementation, keyed by the LLM_PROVIDER
 * value that selects it. Add a new provider by implementing LlmPort,
 * registering its class below in `providers`, and adding one line
 * here — see llm.port.ts's doc comment for the full checklist.
 */
function selectLlmAdapter(
  config: AppConfigService,
  anthropic: AnthropicLlmAdapter,
): LlmPort {
  switch (config.llmProvider) {
    case 'anthropic':
      return anthropic;
    default:
      throw new UnsupportedLlmProviderError(config.llmProvider);
  }
}

/**
 * Split out from DraftingModule so LLM access is a shared leaf
 * dependency, not something ScoringModule has to get through
 * DraftingModule — DraftingModule needs ScoringModule (to score its
 * drafts) AND ScoringModule needs LLM_PORT (to judge them), which
 * would otherwise be a real circular NestJS module dependency.
 * Both DraftingModule and ScoringModule import this instead.
 *
 * Web search is SearXNG-only since the Tavily removal — there is no
 * provider switch. WEB_SEARCH_PORT is bound directly to
 * SearxngSearchAdapter; a missing SEARXNG_BASE_URL fails loudly at
 * search time (WebSearchNotConfiguredError), never a silent fallback.
 */
@Module({
  imports: [AppConfigModule],
  providers: [
    AnthropicLlmAdapter,
    SearxngSearchAdapter,
    {
      provide: WEB_SEARCH_PORT,
      useExisting: SearxngSearchAdapter,
    },
    {
      provide: LLM_PORT,
      useFactory: selectLlmAdapter,
      inject: [AppConfigService, AnthropicLlmAdapter],
    },
  ],
  exports: [LLM_PORT, WEB_SEARCH_PORT],
})
export class LlmModule {}
