import { CurrentPrincipal, Scopes } from '@timonics/auth-guard';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { ADMIN_SCOPE, type Principal } from '../../auth/principal';
import { assertClientInTenant } from '../application/assert-client';
import { ClientRegistry } from '../application/client-registry.service';
import { ManageClientConfigsUseCase } from '../application/manage-client-configs.use-case';
import type { ClientConfigRecord } from '../domain/client-config.types';
import {
  ClientConfigType,
  ClientLlmConfigType,
  ClientLlmInput,
  ClientCerberusAppConfigType,
  ClientCerberusAppInput,
} from './graphql/client-config.type';

/**
 * Clients are always the caller's own: the tenant is the Cerberus organization
 * on the token, never an argument. Reading is open to any member of the
 * organization; creating, changing or deleting a client (which stores secrets)
 * needs the org:admin scope.
 */
@Resolver(() => ClientConfigType)
export class ClientConfigsResolver {
  constructor(
    private readonly manage: ManageClientConfigsUseCase,
    private readonly registry: ClientRegistry,
  ) {}

  @Query(() => [ClientConfigType], { description: "Every client of the caller's organization." })
  clientConfigs(@CurrentPrincipal() principal: Principal): Promise<ClientConfigRecord[]> {
    return this.registry.forTenant(principal.orgId);
  }

  @Query(() => ClientConfigType, { description: "One of the caller's organization's clients." })
  clientConfig(@Args('clientKey') clientKey: string, @CurrentPrincipal() principal: Principal): Promise<ClientConfigRecord> {
    return assertClientInTenant(this.registry, principal.orgId, clientKey);
  }

  @ResolveField(() => ClientLlmConfigType, {
    nullable: true,
    description: 'This blog\'s own LLM config; null when it uses the deployment env defaults.',
  })
  llm(@Parent() client: ClientConfigRecord): ClientLlmConfigType | null {
    return toLlmType(client);
  }

  @ResolveField(() => ClientCerberusAppConfigType, {
    nullable: true,
    description: 'This blog\'s own Cerberus app; null when it uses the deployment env defaults.',
  })
  cerberusApp(@Parent() client: ClientConfigRecord): ClientCerberusAppConfigType | null {
    return toCerberusAppType(client);
  }

  @Mutation(() => ClientConfigType, {
    description:
      'Create or change one of your organization\'s clients in ONE call: its blog/domain, its own LLM and Cerberus ' +
      'app (the client_credentials app EQ calls Calliope as). A client that does not exist yet is created in your organization and then needs blogUuid and ' +
      'domain; a blog already bound to another of your clients is refused, and a key used by another organization ' +
      'answers "not configured". Omit an argument (or a field in it) to leave it unchanged; pass null to clear it. ' +
      'Unset values fall back to the deployment defaults. Secrets (llm.apiKey, cerberusApp.appSecret) are stored ' +
      'encrypted and never returned; changing an endpoint or app id without its secret clears that stored secret. ' +
      'Requires the org:admin scope.',
  })
  @Scopes(ADMIN_SCOPE)
  async setClientConfig(
    @Args('clientKey') clientKey: string,
    @Args('blogUuid', { type: () => String, nullable: true }) blogUuid: string | undefined,
    @Args('domain', { type: () => String, nullable: true }) domain: string | undefined,
    @Args('llm', { type: () => ClientLlmInput, nullable: true }) llm: ClientLlmInput | null | undefined,
    @Args('cerberusApp', { type: () => ClientCerberusAppInput, nullable: true }) cerberusApp: ClientCerberusAppInput | null | undefined,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ClientConfigRecord> {
    const existing = await this.registry.find(clientKey);
    if (existing) await assertClientInTenant(this.registry, principal.orgId, clientKey);
    return this.manage.set(
      clientKey,
      {
        // A new client belongs to the caller's organization; an existing one never moves.
        ...(existing ? {} : { tenantId: principal.orgId }),
        ...(blogUuid ? { blogUuid } : {}),
        ...(domain ? { domain } : {}),
        ...(llm !== undefined ? { llm: llm ? plain(llm) : null } : {}),
        ...(cerberusApp !== undefined ? { cerberusApp: cerberusApp ? plain(cerberusApp) : null } : {}),
      },
      principal.subjectId,
    );
  }

  @Mutation(() => Boolean, {
    description:
      'Remove one of your organization\'s clients. Jobs already created keep the blog they were created with; ' +
      'new calls for this client fail. Requires the org:admin scope.',
  })
  @Scopes(ADMIN_SCOPE)
  async deleteClientConfig(@Args('clientKey') clientKey: string, @CurrentPrincipal() principal: Principal): Promise<boolean> {
    await assertClientInTenant(this.registry, principal.orgId, clientKey);
    return this.manage.remove(clientKey, principal.subjectId);
  }
}

const toLlmType = (client: ClientConfigRecord): ClientLlmConfigType | null => {
  if (
    client.llmProvider === null &&
    client.llmModel === null &&
    client.llmBaseUrl === null &&
    client.llmApiKeyEncrypted === null
  ) {
    return null;
  }
  return {
    provider: client.llmProvider ?? 'anthropic',
    model: client.llmModel,
    baseUrl: client.llmBaseUrl,
    apiKeySet: client.llmApiKeyEncrypted !== null,
  };
};

const toCerberusAppType = (client: ClientConfigRecord): ClientCerberusAppConfigType | null => {
  if (client.cerberusAppId === null && client.cerberusAppSecretEncrypted === null) return null;
  return { appId: client.cerberusAppId, appSecretSet: client.cerberusAppSecretEncrypted !== null };
};

/** GraphQL input objects have a null prototype; copy to a plain object so the use case can read them normally. */
const plain = <T extends object>(input: T): T => ({ ...input });
