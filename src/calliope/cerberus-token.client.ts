import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { ContentServiceError, ContentServiceNotConfiguredError } from './calliope.errors';

export interface AppCredentials {
  readonly appId: string;
  readonly appSecret: string;
}

interface CachedToken {
  readonly token: string;
  readonly expiresAt: number;
}

/** Re-mint this long before Cerberus's expiry so a token never dies mid-request. */
const EXPIRY_SKEW_MS = 30_000;
const TOKEN_TIMEOUT_MS = 10_000;

/**
 * Mints Cerberus APP tokens with the OAuth2 client_credentials grant
 * (POST CERBERUS_TOKEN_URL, form-encoded). Cerberus signs a `typ: app` JWT
 * bound to the app's organization, with the requested scope narrowed to the
 * app's allow-list — so a granted scope missing the one EQ needs is reported
 * here, naming the fix, instead of surfacing later as a bare 401 from
 * Calliope. Tokens are cached per (app, scope) until shortly before expiry;
 * there is no refresh token — apps simply re-mint.
 */
@Injectable()
export class CerberusTokenClient {
  private readonly logger = new Logger(CerberusTokenClient.name);
  private readonly cache = new Map<string, CachedToken>();

  constructor(private readonly config: AppConfigService) {}

  async token(app: AppCredentials, clientKey?: string): Promise<string> {
    const { tokenUrl, appScope } = this.config.cerberus;
    if (!tokenUrl) throw new ContentServiceNotConfiguredError(['CERBERUS_TOKEN_URL'], clientKey);
    const key = `${app.appId}\u0000${appScope}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.token;

    let res: Response;
    try {
      res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: app.appId,
          client_secret: app.appSecret,
          scope: appScope,
        }).toString(),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ContentServiceError(`Cerberus token request failed: ${(error as Error).message}`, null);
    }

    const body = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
      scope?: unknown;
      code?: unknown;
      error?: unknown;
    } | null;
    if (!res.ok || typeof body?.access_token !== 'string') {
      // Cerberus answers a bad client_id/secret with a deliberately vague code; never echo the secret.
      const code = typeof body?.code === 'string' ? body.code : typeof body?.error === 'string' ? body.error : null;
      throw new ContentServiceError(
        `Cerberus refused the client_credentials grant for app ${app.appId} (HTTP ${res.status}${code ? `, ${code}` : ''}). ` +
          'Check the app id/secret and that the app is not revoked.',
        res.status,
        code,
      );
    }

    const granted = typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean) : [];
    const missing = appScope.split(/\s+/).filter((s) => s && !granted.includes(s));
    if (missing.length > 0) {
      throw new ContentServiceError(
        `Cerberus app ${app.appId} was not granted ${missing.join(', ')} (granted: ${granted.join(' ') || 'nothing'}). ` +
          "Add it to the app's allowed scopes in Cerberus — Calliope's write routes require content:write.",
        403,
        'authorization.scope.missing',
      );
    }

    const ttlMs = (typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 300) * 1000;
    this.cache.set(key, { token: body.access_token, expiresAt: Date.now() + ttlMs - EXPIRY_SKEW_MS });
    this.logger.debug(`Minted a Cerberus app token for ${app.appId} (expires in ${Math.round(ttlMs / 1000)}s)`);
    return body.access_token;
  }

  /** Forget a cached token — called after Calliope rejects it (revoked app, rotated key). */
  invalidate(app: AppCredentials): void {
    this.cache.delete(`${app.appId}\u0000${this.config.cerberus.appScope}`);
  }
}
