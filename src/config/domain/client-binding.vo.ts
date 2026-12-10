/**
 * Resolves a clientId (e.g. "acme") to the identifiers it maps to: the
 * Cerberus organization (tenantId) and the Calliope blog id, never clientId.
 */
export interface ClientBinding {
  readonly clientId: string;
  readonly tenantId: string;
  readonly blogUuid: string;
  readonly domain: string;
}
