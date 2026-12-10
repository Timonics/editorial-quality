import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import type { ClientBinding } from '../../config/domain/client-binding.vo';
import { ClientNotConfiguredError } from '../../config/domain/client-not-configured.error';
import {
  CLIENT_CONFIG_STORE,
  type ClientConfigRecord,
  type ClientConfigStore,
} from '../domain/client-config.types';

/**
 * Where a clientId resolves to its tenant and Calliope blog: the clients stored through the config mutations.
 * Without a DATABASE_URL (the CLI and dashboard modes) there are none.
 */
@Injectable()
export class ClientRegistry {
  private readonly logger = new Logger(ClientRegistry.name);

  constructor(
    @Inject(CLIENT_CONFIG_STORE) private readonly store: ClientConfigStore,
    private readonly config: AppConfigService,
  ) {}

  async list(): Promise<ClientConfigRecord[]> {
    if (!this.config.databaseUrl) return []; // the CLI and dashboard modes have no database, so no clients
    return [...(await this.store.list())].sort(byKey);
  }

  async find(clientKey: string): Promise<ClientConfigRecord | null> {
    if (!this.config.databaseUrl) return null;
    return this.store.get(clientKey);
  }

  async has(clientKey: string): Promise<boolean> {
    return (await this.find(clientKey)) !== null;
  }

  /** Resolve a clientId to its ecosystem binding, or throw if unknown. */
  async resolve(clientKey: string): Promise<ClientBinding> {
    const found = await this.find(clientKey);
    if (!found) throw new ClientNotConfiguredError(clientKey);
    return { clientId: found.clientKey, tenantId: found.tenantId, blogUuid: found.blogUuid, domain: found.domain };
  }

  /** Every client bound to this tenant (a tenant can have several blogs). */
  async forTenant(tenantId: string): Promise<ClientConfigRecord[]> {
    return (await this.list()).filter((c) => c.tenantId === tenantId);
  }

  /** The client whose Calliope blog this is, if any (DB-level lookup, not a full scan). */
  async findByBlogUuid(blogUuid: string): Promise<ClientConfigRecord | null> {
    if (!this.config.databaseUrl) return null;
    return this.store.findByBlogUuid(blogUuid.trim());
  }

  /** The client whose domain this is, if any (the draft job's `site` arg is a domain). */
  async findByDomain(domain: string): Promise<ClientConfigRecord | null> {
    if (!this.config.databaseUrl) return null;
    // The needle is lowercased for consistency with the write path (create/
    // update store domains lowercase); the store's comparison is
    // case-insensitive, which also covers rows written before that
    // normalization existed.
    return this.store.findByDomain(domain.trim().toLowerCase());
  }
}

const byKey = (a: ClientConfigRecord, b: ClientConfigRecord): number => a.clientKey.localeCompare(b.clientKey);
