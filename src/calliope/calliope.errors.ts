/**
 * A Calliope (or Cerberus token) call cannot be made because something it
 * needs is not configured — named precisely, so the operator fixes the real
 * gap instead of guessing.
 */
export class ContentServiceNotConfiguredError extends Error {
  constructor(
    readonly missing: readonly string[],
    clientKey?: string,
  ) {
    const gap = missing.join(', ');
    super(
      clientKey
        ? `Calliope access is not configured for client "${clientKey}" (missing: ${gap}). Give the client its own ` +
            `Cerberus app with setClientConfig(clientKey: "${clientKey}", cerberusApp: { appId, appSecret }), or set the ` +
            'deployment defaults (CERBERUS_APP_ID, CERBERUS_APP_SECRET).'
        : `Calliope access is not configured (missing: ${gap}). This call ran outside any client, so it uses the ` +
            'deployment defaults: CALLIOPE_BASE_URL, CALLIOPE_BLOG_ID, CERBERUS_TOKEN_URL, CERBERUS_APP_ID, CERBERUS_APP_SECRET.',
    );
    this.name = 'ContentServiceNotConfiguredError';
  }
}

/**
 * A Calliope or Cerberus call failed. `status` is the HTTP status (null for a
 * network error or timeout) and `code` Calliope's machine-readable error code
 * (e.g. `article.publish.incomplete`, `blog.forbidden`) when it sent one.
 */
export class ContentServiceError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ContentServiceError';
  }
}
