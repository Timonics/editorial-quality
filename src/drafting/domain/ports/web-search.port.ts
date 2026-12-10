export const WEB_SEARCH_PORT = Symbol('WEB_SEARCH_PORT');

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly content: string;
}

/**
 * A real web search, executed by our own code (not an LLM vendor's
 * hosted tool) — see AnthropicLlmAdapter's client-side tool loop for
 * why: full visibility into every query and result, no black box.
 */
export interface WebSearchPort {
  search(query: string, maxResults?: number): Promise<WebSearchResultItem[]>;
}
