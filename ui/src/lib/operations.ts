import type { ClientConfig } from './types';

export const CLIENT_CONFIG_FRAGMENT = /* GraphQL */ `
  fragment ClientConfigFields on ClientConfigType {
    blogUuid
    clientKey
    createdAt
    createdBy
    domain
    llm {
      apiKeySet
      baseUrl
      model
      provider
    }
    cerberusApp {
      appId
      appSecretSet
    }
    tenantId
    updatedAt
  }
`;

export const LIST_CLIENTS_QUERY = /* GraphQL */ `
  query EqUiClientConfigs {
    clientConfigs {
      ...ClientConfigFields
    }
  }
  ${CLIENT_CONFIG_FRAGMENT}
`;

// setClientConfig takes individual nullable args (not one input object); unset
// optional args are simply omitted so "leave unchanged" semantics apply.
export const SET_CLIENT_MUTATION = /* GraphQL */ `
  mutation EqUiSetClientConfig(
    $clientKey: String!
    $blogUuid: String
    $domain: String
    $llm: ClientLlmInput
    $cerberusApp: ClientCerberusAppInput
  ) {
    setClientConfig(
      clientKey: $clientKey
      blogUuid: $blogUuid
      domain: $domain
      llm: $llm
      cerberusApp: $cerberusApp
    ) {
      ...ClientConfigFields
    }
  }
  ${CLIENT_CONFIG_FRAGMENT}
`;

export const DELETE_CLIENT_MUTATION = /* GraphQL */ `
  mutation EqUiDeleteClientConfig($clientKey: String!) {
    deleteClientConfig(clientKey: $clientKey)
  }
`;

export interface ListClientsData {
  clientConfigs: ClientConfig[];
}

export interface SetClientData {
  setClientConfig: ClientConfig;
}

export interface DeleteClientData {
  deleteClientConfig: boolean;
}
