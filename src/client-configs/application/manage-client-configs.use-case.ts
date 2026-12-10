import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { encryptSecret } from '../../common/crypto/secret-box';
import {
  CLIENT_CONFIG_STORE,
  CLIENT_KEY_PATTERN,
  ClientBlogTakenError,
  ClientConfigExistsError,
  type ClientConfigPatch,
  type ClientConfigRecord,
  type ClientConfigStore,
  type ClientLlmConfigInput,
  type ClientCerberusAppConfigInput,
} from '../domain/client-config.types';
import { ClientRegistry } from './client-registry.service';
import { ClientSettings } from './client-settings.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validDomain(domain: string): boolean {
  try {
    return new URL(`https://${domain}`).hostname === domain && /^[a-z0-9.-]+$/.test(domain);
  } catch {
    return false;
  }
}

function nonEmpty(value: string | null | undefined, what: string): string | null {
  if (value === null) return null;
  const trimmed = value?.trim();
  if (!trimmed) throw new BadRequestException(`${what} must not be empty (pass null to clear it)`);
  return trimmed;
}

function requireSecretValue(value: string, what: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new BadRequestException(`${what} must not be empty (pass null to clear it)`);
  return trimmed;
}

function normalizeHttpUrl(raw: string, what: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new BadRequestException(`${what} must be a valid http(s) URL, e.g. https://api.example.com`);
  }
  // SSRF / key-exfiltration guard: the stored LLM apiKey is sent to this URL, so plain http is refused except on loopback dev hosts,
  // and any https host is accepted (deployment-level host allow-listing, if
  // ever needed, belongs in a reverse proxy — see REVIEW notes).
  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol === 'http:' && !isLoopback) {
    throw new BadRequestException(`${what} must use https (http is only allowed for localhost)`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`${what} must be a valid http(s) URL`);
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const blogTaken = (tenantId?: string, blogUuid?: string): ConflictException =>
  new ConflictException(
    `A client is already bound to this tenant's blog${tenantId && blogUuid ? ` (tenant ${tenantId}, blog ${blogUuid})` : ''}; ` +
      'use that client, or delete it first',
  );

/** The provider's public endpoint — where a stored key goes when no custom baseUrl is set. */
const PROVIDER_DEFAULT_BASE_URL = 'https://api.anthropic.com';

/** Everything setClientConfig can change; omitted = unchanged, null = clear. */
export interface SetClientConfigInput {
  tenantId?: string;
  blogUuid?: string;
  domain?: string;
  llm?: ClientLlmConfigInput | null;
  cerberusApp?: ClientCerberusAppConfigInput | null;
}

/** Create, change and remove the clients (tenant + Calliope blog) eq-ce writes for. */
@Injectable()
export class ManageClientConfigsUseCase {
  private readonly logger = new Logger(ManageClientConfigsUseCase.name);

  constructor(
    @Inject(CLIENT_CONFIG_STORE) private readonly store: ClientConfigStore,
    private readonly registry: ClientRegistry,
    private readonly settings: ClientSettings,
    private readonly config: AppConfigService,
  ) {}

  list(): Promise<ClientConfigRecord[]> {
    return this.registry.list();
  }

  async get(clientKey: string): Promise<ClientConfigRecord> {
    const found = await this.registry.find(clientKey);
    if (!found) throw new NotFoundException(`Client "${clientKey}" is not configured`);
    return found;
  }

  /**
   * Create OR change a client in ONE call: its tenant/blog/domain, its own
   * LLM and Cerberus app. A client that does
   * not exist yet is created (tenantId, blogUuid and domain are then required);
   * a mistyped key for a blog that already has a client is refused by the unique
   * (tenant, blog) index rather than creating a duplicate. Omitted = unchanged;
   * a field set to null clears it; a whole block set to null clears all of it.
   * Unset values fall back to the deployment defaults at draft time. Secrets
   * (LLM apiKey, Cerberus appSecret) are stored AES-GCM
   * encrypted and never returned.
   *
   * Security invariants (Sentinel review):
   * - llm baseUrl is https-only (see normalizeHttpUrl).
   * - Storing an llm apiKey with no baseUrl (own or stored) pins baseUrl to the
   *   provider's public endpoint, so a tenant key can never ride the
   *   deployment-wide ANTHROPIC_BASE_URL (which may point at another tenant's proxy).
   * - Changing an endpoint/identity (llm baseUrl, cerberusApp appId) without re-supplying its secret in the SAME call clears the stored
   *   secret: a secret must never be sent to a newly-set endpoint or kept for a
   *   different app.
   */
  async set(clientKey: string, input: SetClientConfigInput, actor: string | null): Promise<ClientConfigRecord> {
    const current = await this.registry.find(clientKey);
    if (!current) return this.createWith(clientKey, input, actor);
    const identity: { tenantId?: string; blogUuid?: string; domain?: string } = {};
    if (input.tenantId !== undefined) identity.tenantId = input.tenantId;
    if (input.blogUuid !== undefined) identity.blogUuid = input.blogUuid;
    if (input.domain !== undefined) identity.domain = input.domain;
    const patch: ClientConfigPatch = {
      ...(Object.keys(identity).length > 0 ? this.validated(identity, true) : {}),
      ...this.llmPatch(clientKey, current, input.llm),
      ...this.cerberusAppPatch(clientKey, current, input.cerberusApp),
    };
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('Nothing to change: pass tenantId, blogUuid, domain, llm or cerberusApp');
    }
    let updated: ClientConfigRecord | null;
    try {
      updated = await this.patchAndInvalidate(clientKey, patch);
    } catch (error) {
      if (error instanceof ClientBlogTakenError) throw blogTaken(patch.tenantId, patch.blogUuid);
      throw error;
    }
    if (!updated) throw new NotFoundException(`Client "${clientKey}" is not configured`);
    this.logger.log(`Client "${clientKey}" updated by ${actor ?? 'unknown'}: ${Object.keys(patch).join(', ')}`);
    return updated;
  }

  /** The create branch of set(): a new client with its settings in a single insert. */
  private async createWith(clientKey: string, input: SetClientConfigInput, actor: string | null): Promise<ClientConfigRecord> {
    const key = clientKey.trim();
    if (!CLIENT_KEY_PATTERN.test(key)) {
      throw new BadRequestException(
        'clientKey must be lowercase letters, digits, "-" or "_", start with a letter or digit, and be at most 63 characters',
      );
    }
    if (!input.tenantId || !input.blogUuid || !input.domain) {
      throw new NotFoundException(
        `Client "${key}" is not configured. To create it, pass tenantId, blogUuid and domain (check the key if you meant an existing client)`,
      );
    }
    const identity = this.validated({ tenantId: input.tenantId, blogUuid: input.blogUuid, domain: input.domain });
    const settings: ClientConfigPatch = {
      ...this.llmPatch(key, null, input.llm),
      ...this.cerberusAppPatch(key, null, input.cerberusApp),
    };
    try {
      const created = await this.store.create({ clientKey: key, ...identity, ...settings, createdBy: actor });
      this.logger.log(
        `Client "${key}" created by ${actor ?? 'unknown'} (tenant ${identity.tenantId}, blog ${identity.blogUuid})` +
          (Object.keys(settings).length > 0 ? `; settings: ${Object.keys(settings).join(', ')}` : ''),
      );
      return created;
    } catch (error) {
      if (error instanceof ClientConfigExistsError) {
        throw new ConflictException(`Client "${key}" already exists; call setClientConfig again to change it`);
      }
      if (error instanceof ClientBlogTakenError) throw blogTaken(identity.tenantId, identity.blogUuid);
      throw error;
    }
  }

  private llmPatch(
    clientKey: string,
    current: ClientConfigRecord | null,
    input: ClientLlmConfigInput | null | undefined,
  ): ClientConfigPatch {
    if (input === undefined) return {};
    if (input === null) {
      return { llmProvider: null, llmModel: null, llmBaseUrl: null, llmApiKeyEncrypted: null };
    }
    const patch: ClientConfigPatch = {};
    if (input.provider !== undefined) {
      const provider = input.provider?.trim();
      if (provider !== null && provider !== undefined && provider !== 'anthropic') {
        throw new BadRequestException(`llm provider "${provider}" is not supported; use "anthropic"`);
      }
      patch.llmProvider = provider ?? null;
    }
    if (input.model !== undefined) patch.llmModel = nonEmpty(input.model, 'llm model');
    if (input.baseUrl !== undefined) {
      patch.llmBaseUrl = input.baseUrl === null ? null : normalizeHttpUrl(input.baseUrl, 'llm baseUrl');
    }
    if (input.apiKey !== undefined) {
      patch.llmApiKeyEncrypted =
        input.apiKey === null ? null : encryptSecret(requireSecretValue(input.apiKey, 'llm apiKey'), this.requireSecretsKey());
    }
    const effectiveBaseUrl = patch.llmBaseUrl !== undefined ? patch.llmBaseUrl : (current?.llmBaseUrl ?? null);
    if (patch.llmApiKeyEncrypted && !effectiveBaseUrl) patch.llmBaseUrl = PROVIDER_DEFAULT_BASE_URL;
    if (patch.llmBaseUrl !== undefined && input.apiKey === undefined && current) {
      if (patch.llmBaseUrl !== current.llmBaseUrl && current.llmApiKeyEncrypted) {
        this.logger.warn(
          `Client "${clientKey}": llm baseUrl changed without re-supplying the apiKey — the stored key is CLEARED so it is never sent to the new endpoint`,
        );
        patch.llmApiKeyEncrypted = null;
      }
    }
    return patch;
  }

  private cerberusAppPatch(
    clientKey: string,
    current: ClientConfigRecord | null,
    input: ClientCerberusAppConfigInput | null | undefined,
  ): ClientConfigPatch {
    if (input === undefined) return {};
    if (input === null) return { cerberusAppId: null, cerberusAppSecretEncrypted: null };
    const patch: ClientConfigPatch = {};
    if (input.appId !== undefined) patch.cerberusAppId = nonEmpty(input.appId, 'cerberusApp appId');
    if (input.appSecret !== undefined) {
      patch.cerberusAppSecretEncrypted =
        input.appSecret === null
          ? null
          : encryptSecret(requireSecretValue(input.appSecret, 'cerberusApp appSecret'), this.requireSecretsKey());
    }
    if (patch.cerberusAppId !== undefined && input.appSecret === undefined && current) {
      if (patch.cerberusAppId !== current.cerberusAppId && current.cerberusAppSecretEncrypted) {
        this.logger.warn(
          `Client "${clientKey}": cerberusApp appId changed without re-supplying the appSecret — the stored secret is CLEARED because it belongs to the previous app`,
        );
        patch.cerberusAppSecretEncrypted = null;
      }
    }
    return patch;
  }

  async remove(clientKey: string, actor: string | null): Promise<boolean> {
    const removed = await this.store.delete(clientKey);
    if (!removed) {
      throw new NotFoundException(`Client "${clientKey}" is not configured`);
    }
    this.settings.invalidate(clientKey);
    this.logger.log(`Client "${clientKey}" deleted by ${actor ?? 'unknown'}`);
    return true;
  }

  private applyPatch(
    clientKey: string,
    patch: ClientConfigPatch,
    actor: string | null,
    what: string,
  ): Promise<ClientConfigRecord> {
    return this.patchAndInvalidate(clientKey, patch).then((updated) => {
      if (!updated) throw new NotFoundException(`Client "${clientKey}" is not configured`);
      this.logger.log(`Client "${clientKey}" ${what} updated by ${actor ?? 'unknown'}: ${Object.keys(patch).join(', ')}`);
      return updated;
    });
  }

  private async patchAndInvalidate(clientKey: string, patch: ClientConfigPatch): Promise<ClientConfigRecord | null> {
    const updated = await this.store.update(clientKey, patch);
    if (updated) this.settings.invalidate(clientKey);
    return updated;
  }

  private requireSecretsKey(): string {
    const key = this.config.secretsKey;
    if (!key) {
      throw new ServiceUnavailableException(
        'EQCE_SECRETS_KEY is not set (32+ characters), so the secret cannot be stored. Set it and try again.',
      );
    }
    return key;
  }

  private validated<T extends { tenantId?: string; blogUuid?: string; domain?: string }>(
    input: T,
    partial = false,
  ): { tenantId: string; blogUuid: string; domain: string } {
    const out: Record<string, string> = {};
    const tenantId = input.tenantId?.trim();
    const blogUuid = input.blogUuid?.trim();
    const domain = input.domain?.trim().toLowerCase();
    if (tenantId !== undefined || !partial) {
      if (!tenantId || !UUID.test(tenantId)) throw new BadRequestException('tenantId must be a UUID');
      out.tenantId = tenantId;
    }
    if (blogUuid !== undefined || !partial) {
      if (!blogUuid || !UUID.test(blogUuid)) throw new BadRequestException('blogUuid must be a UUID');
      out.blogUuid = blogUuid;
    }
    if (domain !== undefined || !partial) {
      if (!domain || !validDomain(domain)) throw new BadRequestException('domain must be a host name such as "example.com"');
      out.domain = domain;
    }
    return out as { tenantId: string; blogUuid: string; domain: string };
  }
}
