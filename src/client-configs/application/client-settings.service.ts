import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { decryptSecret } from '../../common/crypto/secret-box';
import { runInClientContext } from '../domain/client-context';
import {
  CLIENT_CONFIG_STORE,
  type ClientConfigStore,
  type ResolvedClientLlm,
  type ResolvedClientCerberusApp,
} from '../domain/client-config.types';

const CACHE_MS = 10_000;

interface ResolvedClientSettings {
  llm: ResolvedClientLlm | null;
  cerberusApp: ResolvedClientCerberusApp | null;
  /** The Calliope blog bound to the client (null for an unknown client). */
  blogUuid: string | null;
}

const NONE: ResolvedClientSettings = { llm: null, cerberusApp: null, blogUuid: null };

/**
 * The per-client LLM and Cerberus app settings: the row's own columns, decrypted on
 * read (cached a few seconds, invalidated on writes). Returns null when the
 * client is unknown or has nothing configured — callers fall back to the
 * deployment env defaults (ANTHROPIC_*).
 *
 * CACHE SCOPE (Sentinel review): this cache is single-process. Invalidation
 * fires on writes through THIS process's ManageClientConfigsUseCase; another
 * replica (or a direct DB write) is picked up only after the 10s TTL. That
 * window is documented and accepted for the current single-replica
 * deployment — if EQ ever runs multi-replica, shorten the TTL or move
 * invalidation to a pubsub channel.
 */
@Injectable()
export class ClientSettings {
  private readonly logger = new Logger(ClientSettings.name);
  private readonly cache = new Map<string, { at: number } & ResolvedClientSettings>();

  constructor(
    @Inject(CLIENT_CONFIG_STORE) private readonly store: ClientConfigStore,
    private readonly config: AppConfigService,
  ) {}

  async resolveLlm(clientKey: string): Promise<ResolvedClientLlm | null> {
    return (await this.resolve(clientKey)).llm;
  }

  async resolveCerberusApp(clientKey: string): Promise<ResolvedClientCerberusApp | null> {
    return (await this.resolve(clientKey)).cerberusApp;
  }

  /**
   * Run `fn` for this client: Calliope persona/publish calls made anywhere inside it
   * use the client's own Cerberus app and blog (see client-context.ts). An unknown
   * client, or no clientKey, just runs `fn` with no context (env defaults apply).
   * A settings lookup failure is logged and treated as "no per-client config" —
   * it must not turn a draft into a hard failure by itself.
   */
  async runAs<T>(clientKey: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!clientKey) return fn();
    let settings: ResolvedClientSettings;
    try {
      settings = await this.resolve(clientKey);
    } catch (error) {
      this.logger.warn(`Client "${clientKey}": settings lookup failed (${(error as Error).message}); using env defaults`);
      return fn();
    }
    if (settings.blogUuid === null) return fn(); // unknown client, or no database in this mode
    return runInClientContext({ clientKey, blogUuid: settings.blogUuid, cerberusApp: settings.cerberusApp }, fn);
  }

  /** Forget a client's cached value; called after its config is changed. */
  invalidate(clientKey: string): void {
    this.cache.delete(clientKey);
  }

  private async resolve(clientKey: string): Promise<ResolvedClientSettings> {
    const hit = this.cache.get(clientKey);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit;
    const value = await this.load(clientKey);
    this.cache.set(clientKey, { at: Date.now(), ...value });
    return value;
  }

  private async load(clientKey: string): Promise<ResolvedClientSettings> {
    if (!this.config.databaseUrl) return NONE; // CLI mode has no database
    const row = await this.store.get(clientKey);
    if (!row) return NONE;
    const llmConfigured =
      row.llmProvider !== null || row.llmModel !== null || row.llmBaseUrl !== null || row.llmApiKeyEncrypted !== null;
    const appConfigured = row.cerberusAppId !== null || row.cerberusAppSecretEncrypted !== null;
    return {
      llm: llmConfigured
        ? {
            provider: row.llmProvider ?? 'anthropic',
            model: row.llmModel,
            baseUrl: row.llmBaseUrl,
            apiKey: this.decrypt(row.llmApiKeyEncrypted, clientKey, 'LLM API key'),
            source: 'DB',
          }
        : null,
      blogUuid: row.blogUuid,
      cerberusApp: appConfigured
        ? {
            appId: row.cerberusAppId,
            appSecret: this.decrypt(row.cerberusAppSecretEncrypted, clientKey, 'Cerberus app secret'),
            source: 'DB',
          }
        : null,
    };
  }

  /** A secret that cannot be decrypted is treated as unset (with a warning), never as fatal. */
  private decrypt(encrypted: string | null, clientKey: string, what: string): string | null {
    if (!encrypted) return null;
    const key = this.config.secretsKey;
    if (!key) {
      this.logger.warn(`Client "${clientKey}": ${what} is stored but EQCE_SECRETS_KEY is not set; treating it as unset`);
      return null;
    }
    try {
      return decryptSecret(encrypted, key);
    } catch (error) {
      this.logger.warn(
        `Client "${clientKey}": stored ${what} cannot be read (${(error as Error).message}); treating it as unset`,
      );
      return null;
    }
  }
}
