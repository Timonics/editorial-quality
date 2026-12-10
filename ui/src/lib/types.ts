export interface ClientLlmConfig {
  apiKeySet: boolean;
  baseUrl: string | null;
  model: string | null;
  provider: string;
}

export interface ClientCerberusAppConfig {
  appId: string | null;
  appSecretSet: boolean;
}

export interface ClientConfig {
  blogUuid: string;
  clientKey: string;
  createdAt: string;
  createdBy: string | null;
  domain: string;
  llm: ClientLlmConfig | null;
  cerberusApp: ClientCerberusAppConfig | null;
  tenantId: string;
  updatedAt: string;
}

export interface SetClientConfigInput {
  clientKey: string;
  blogUuid?: string;
  domain?: string;
  llm?: { provider?: string; model?: string; baseUrl?: string; apiKey?: string };
  cerberusApp?: { appId?: string; appSecret?: string };
}
