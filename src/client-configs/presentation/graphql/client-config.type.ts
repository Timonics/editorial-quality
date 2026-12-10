import { Field, InputType, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'This client/blog\'s own LLM config. Unset fields fall back to the deployment env defaults.' })
export class ClientLlmConfigType {
  @Field({ description: 'The LLM provider, e.g. "anthropic".' })
  provider!: string;

  @Field(() => String, { nullable: true, description: 'The model override, e.g. "claude-sonnet-4-5".' })
  model!: string | null;

  @Field(() => String, { nullable: true, description: 'The provider API base URL override.' })
  baseUrl!: string | null;

  @Field({ description: 'Whether an API key is stored (the key itself is never returned).' })
  apiKeySet!: boolean;
}

@ObjectType({
  description:
    'This client/blog\'s own Cerberus app: the app (client_credentials, needs the content:write scope) EQ gets a Cerberus token from to read the writer\'s persona and write drafts into this blog on Calliope. Unset falls back to the deployment env defaults.',
})
export class ClientCerberusAppConfigType {
  @Field(() => String, { nullable: true, description: 'The Cerberus app id (not a secret).' })
  appId!: string | null;

  @Field({ description: 'Whether an app secret is stored (the secret itself is never returned).' })
  appSecretSet!: boolean;
}

@ObjectType({ description: 'A client (tenant + Calliope blog) that eq-ce writes articles for.' })
export class ClientConfigType {
  @Field({ description: 'The name used in other calls, e.g. "acme" or "globex".' })
  clientKey!: string;

  @Field()
  tenantId!: string;

  @Field()
  blogUuid!: string;

  @Field()
  domain!: string;

  @Field(() => ClientLlmConfigType, { nullable: true, description: 'This blog\'s own LLM config; null when it uses the env defaults.' })
  llm!: ClientLlmConfigType | null;

  @Field(() => ClientCerberusAppConfigType, { nullable: true, description: 'This blog\'s own Cerberus app; null when it uses the env defaults.' })
  cerberusApp!: ClientCerberusAppConfigType | null;

  @Field(() => String, { nullable: true, description: 'Cerberus subject (user or app id) of who created it.' })
  createdBy!: string | null;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;
}

@InputType({ description: 'A client\'s own LLM. Omit a field to leave it; pass null to clear it.' })
export class ClientLlmInput {
  @Field(() => String, { nullable: true, description: 'Only "anthropic" (any Anthropic-format endpoint) is supported.' })
  provider?: string | null;

  @Field(() => String, { nullable: true, description: 'The model name, e.g. "claude-sonnet-5" or "MiniMax-M3".' })
  model?: string | null;

  @Field(() => String, { nullable: true, description: 'The provider API base URL (https). Changing it without apiKey clears the stored key.' })
  baseUrl?: string | null;

  @Field(() => String, { nullable: true, description: 'The provider API key. Stored encrypted, never returned.' })
  apiKey?: string | null;
}

@InputType({ description: 'A client\'s own Cerberus app. Omit a field to leave it; pass null to clear it.' })
export class ClientCerberusAppInput {
  @Field(() => String, { nullable: true, description: 'The Cerberus app id. Changing it without appSecret clears the stored secret.' })
  appId?: string | null;

  @Field(() => String, { nullable: true, description: 'The Cerberus app secret. Stored encrypted, never returned.' })
  appSecret?: string | null;
}

