/** A client (e.g. "acme") bound to a Cerberus organization (tenant) and a Calliope blog.
 *  Each client also carries its OWN LLM and Cerberus app config — every
 *  blog/site configures its own, even under the same tenant.
 *  Null fields mean "fall back to the deployment env default". A blog is bound to
 *  at most one client per tenant. */
export interface StoredClientConfig {
  clientKey: string;
  tenantId: string;
  blogUuid: string;
  domain: string;
  llmProvider: string | null;
  llmModel: string | null;
  llmBaseUrl: string | null;
  llmApiKeyEncrypted: string | null;
  cerberusAppId: string | null;
  cerberusAppSecretEncrypted: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ClientConfigRecord = StoredClientConfig;

export interface NewClientConfigIdentity {
  clientKey: string;
  tenantId: string;
  blogUuid: string;
  domain: string;
  createdBy: string | null;
}

/** A new client row: its identity plus any per-client settings supplied in the same call. */
export type NewClientConfig = NewClientConfigIdentity &
  Partial<Omit<StoredClientConfig, keyof NewClientConfigIdentity | 'createdAt' | 'updatedAt'>>;

export type ClientConfigPatch = Partial<
  Pick<
    StoredClientConfig,
    | 'tenantId'
    | 'blogUuid'
    | 'domain'
    | 'llmProvider'
    | 'llmModel'
    | 'llmBaseUrl'
    | 'llmApiKeyEncrypted'
    | 'cerberusAppId'
    | 'cerberusAppSecretEncrypted'
  >
>;

export interface ClientConfigStore {
  list(): Promise<StoredClientConfig[]>;
  get(clientKey: string): Promise<StoredClientConfig | null>;
  /** The client bound to this Calliope blog, if any (DB-level lookup, not a full scan). */
  findByBlogUuid(blogUuid: string): Promise<StoredClientConfig | null>;
  /** The client with this domain, if any — compared case-insensitively. */
  findByDomain(domain: string): Promise<StoredClientConfig | null>;
  /** Throws {@link ClientConfigExistsError} when the key is taken, {@link ClientBlogTakenError} when the tenant's blog already has a client. */
  create(input: NewClientConfig): Promise<StoredClientConfig>;
  /** null when there is no such client. Throws {@link ClientBlogTakenError} when the new tenant + blog already has a client. */
  update(clientKey: string, patch: ClientConfigPatch): Promise<StoredClientConfig | null>;
  /** false when there was nothing to delete. */
  delete(clientKey: string): Promise<boolean>;
}
export const CLIENT_CONFIG_STORE = Symbol('CLIENT_CONFIG_STORE');

export class ClientConfigExistsError extends Error {
  constructor(readonly clientKey: string) {
    super(`Client "${clientKey}" already exists`);
  }
}

/** The tenant's blog is already bound to another client (one client per tenant + blog). */
export class ClientBlogTakenError extends Error {
  constructor() {
    super('This tenant\'s blog is already bound to another client');
  }
}

/** lowercase letters, digits, "-" and "_"; starts with a letter or digit. */
export const CLIENT_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** The per-client LLM settings a caller passed to setLlmConfig; null/absent clears a field. */
export interface ClientLlmConfigInput {
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
}

/** The per-client Cerberus app a caller passed to setClientConfig; null/absent clears a field. */
export interface ClientCerberusAppConfigInput {
  appId?: string | null;
  appSecret?: string | null;
}

/** The decrypted per-client LLM config, as the drafting adapter consumes it. */
export interface ResolvedClientLlm {
  provider: string;
  model: string | null;
  baseUrl: string | null;
  apiKey: string | null;
  source: 'DB';
}

/** The decrypted per-client Cerberus app, as the Cerberus token client consumes it (client_credentials). */
export interface ResolvedClientCerberusApp {
  appId: string | null;
  appSecret: string | null;
  source: 'DB';
}
