export type { Principal } from '@timonics/auth-guard';

/**
 * The Cerberus scope that lets a caller change a client's configuration,
 * including its stored secrets (LLM key, app credentials). Cerberus grants
 * it to OWNER/ADMIN members of an organization; plain members can use EQ
 * but not reconfigure it.
 */
export const ADMIN_SCOPE = 'org:admin';
