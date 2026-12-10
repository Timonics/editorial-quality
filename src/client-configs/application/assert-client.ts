import { NotFoundException } from '@nestjs/common';
import type { ClientConfigRecord } from '../domain/client-config.types';
import type { ClientRegistry } from './client-registry.service';

/**
 * The single tenancy rule for client-scoped endpoints: the client must exist
 * AND belong to the caller's tenant (the Cerberus organization on the token).
 * Anything else answers "not configured", so a caller learns nothing about
 * other tenants' clients. Every resolver that touches a client by key goes
 * through here so the rule cannot drift between copies.
 *
 * There is no cross-tenant caller: every Cerberus token carries one org, and
 * TenantGuard refuses tokens without one before any resolver runs.
 */
export async function assertClientInTenant(
  registry: ClientRegistry,
  tenantId: string,
  clientKey: string,
): Promise<ClientConfigRecord> {
  const client = await registry.find(clientKey);
  if (!client || client.tenantId !== tenantId) {
    throw new NotFoundException(`Client "${clientKey}" is not configured`);
  }
  return client;
}

/** Same rule, addressed by the client's blog instead of its key. */
export async function assertBlogInTenant(
  registry: ClientRegistry,
  tenantId: string,
  blogUuid: string,
): Promise<ClientConfigRecord> {
  const client = await registry.findByBlogUuid(blogUuid);
  if (!client || client.tenantId !== tenantId) {
    throw new NotFoundException(`Blog "${blogUuid}" is not configured`);
  }
  return client;
}
