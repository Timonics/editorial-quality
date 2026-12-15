/* eslint-disable no-console */
/**
 * eq-ce client-set / client-list — operator provisioning of EQ clients
 * (one client = one Cerberus org + one Calliope blog).
 *
 * The GraphQL `setClientConfig` mutation is the normal path, but it needs a
 * Cerberus USER token with org:admin — a chicken-and-egg problem when
 * provisioning a brand-new publication. This command runs the same
 * ManageClientConfigsUseCase directly against the database, so it is an
 * operator tool: whoever can run it already holds DATABASE_URL.
 *
 * The Cerberus app secret is read from EQ_CLIENT_CERBERUS_APP_SECRET, never
 * from argv, so it stays out of shell history and process listings.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../common/prisma/prisma.module';
import { ClientConfigsModule } from '../client-configs/client-configs.module';
import { ClientRegistry } from '../client-configs/application/client-registry.service';
import { ManageClientConfigsUseCase } from '../client-configs/application/manage-client-configs.use-case';
import type { ClientConfigRecord } from '../client-configs/domain/client-config.types';

@Module({ imports: [PrismaModule, ClientConfigsModule] })
export class ClientCliModule {}

export const CLIENT_APP_SECRET_ENV = 'EQ_CLIENT_CERBERUS_APP_SECRET';

export interface ClientSetOptions {
  tenant?: string;
  blog?: string;
  domain?: string;
  cerberusAppId?: string;
}

/** Pure: turns CLI options + env into the use case's input. Exported for tests. */
export function clientSetInput(opts: ClientSetOptions, env: NodeJS.ProcessEnv) {
  const secret = env[CLIENT_APP_SECRET_ENV]?.trim();
  if (secret && !opts.cerberusAppId) {
    throw new Error(`${CLIENT_APP_SECRET_ENV} is set but --cerberus-app-id is missing`);
  }
  return {
    ...(opts.tenant ? { tenantId: opts.tenant } : {}),
    ...(opts.blog ? { blogUuid: opts.blog } : {}),
    ...(opts.domain ? { domain: opts.domain } : {}),
    ...(opts.cerberusAppId ? { cerberusApp: { appId: opts.cerberusAppId, ...(secret ? { appSecret: secret } : {}) } } : {}),
  };
}

function describe(c: ClientConfigRecord): string {
  const app = c.cerberusAppId ? `${c.cerberusAppId} (secret ${c.cerberusAppSecretEncrypted ? 'set' : 'MISSING'})` : '— (deployment default)';
  return `${c.clientKey}\n  tenant: ${c.tenantId}\n  blog:   ${c.blogUuid}\n  domain: ${c.domain}\n  cerberus app: ${app}`;
}

async function withUseCase<T>(fn: (ctx: { manage: ManageClientConfigsUseCase; registry: ClientRegistry }) => Promise<T>): Promise<T> {
  const app = await NestFactory.createApplicationContext(ClientCliModule, { logger: ['error'] });
  try {
    return await fn({ manage: app.get(ManageClientConfigsUseCase), registry: app.get(ClientRegistry) });
  } finally {
    await app.close();
  }
}

function fail(error: unknown): never {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

export function clientSetAction() {
  return async (clientKey: string, cmd: ClientSetOptions) => {
    try {
      const input = clientSetInput(cmd, process.env);
      const saved = await withUseCase(({ manage }) => manage.set(clientKey, input, 'eq-ce-cli'));
      console.log(describe(saved));
    } catch (error) {
      fail(error);
    }
  };
}

export function clientListAction() {
  return async () => {
    try {
      const all = await withUseCase(({ registry }) => registry.list());
      console.log(all.length ? all.map(describe).join('\n\n') : 'No clients configured.');
    } catch (error) {
      fail(error);
    }
  };
}
