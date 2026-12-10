export class WebSearchNotConfiguredError extends Error {
  constructor(missingSetting = 'web search provider') {
    super(`${missingSetting} is not configured.`);
    this.name = 'WebSearchNotConfiguredError';
  }
}

export class WebSearchError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'WebSearchError';
  }
}
