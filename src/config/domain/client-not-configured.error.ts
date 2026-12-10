export class ClientNotConfiguredError extends Error {
  constructor(clientId: string) {
    super(`No client binding configured for clientId "${clientId}"`);
    this.name = 'ClientNotConfiguredError';
  }
}

/**
 * A caller passed an explicit clientKey (publishing by client name, not
 * raw blog uuid) and EQ could not resolve it to a stored ClientConfig row —
 * either the key names no client, or the ClientRegistry itself was
 * unavailable. Refusing to fall back to the deployment-wide CALLIOPE_BLOG_ID:
 * a typo'd or cross-tenant key silently shipping to whatever blog the env
 * default points at is exactly the cross-blog misdelivery multi-tenancy must
 * prevent. Fix the clientKey, create the ClientConfig, or pass blogUuid.
 */
export class UnknownClientKeyError extends Error {
  constructor(
    readonly clientKey: string,
    reason?: string,
  ) {
    super(
      `Unknown clientKey "${clientKey}": no ClientConfig row resolves it` +
        (reason ? ` (${reason})` : '') +
        '. Refusing to fall back to CALLIOPE_BLOG_ID — fix the clientKey, create the ClientConfig, or pass an explicit blogUuid.',
    );
    this.name = 'UnknownClientKeyError';
  }
}
