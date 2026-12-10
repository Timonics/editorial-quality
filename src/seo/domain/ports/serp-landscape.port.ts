import type { SerpLandscape } from '../serp-landscape';

export const SERP_LANDSCAPE_BUILDER = Symbol('SERP_LANDSCAPE_BUILDER');

/**
 * Measures the live SERP landscape for a target query (Mechanism A, step
 * 3). Implemented by seo/infrastructure/serp-landscape.builder.ts on top
 * of WebSearchPort + raw page fetches. Contract: NEVER throws and NEVER
 * blocks drafting — a missing SearXNG instance, a failed fetch, or an
 * empty result set all come back as `null`, and the pipeline proceeds
 * without SEO coverage metrics. Same enhancement-not-dependency
 * philosophy as the persona/insights fallbacks in DraftArticleUseCase.
 */
export interface SerpLandscapeBuilderPort {
  buildForQuery(query: string): Promise<SerpLandscape | null>;
}
