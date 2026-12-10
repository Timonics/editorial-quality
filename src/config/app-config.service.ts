import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './env.schema';

@Injectable()
export class AppConfigService {
  constructor(private readonly configService: ConfigService<Env, true>) {}

  get nodeEnv(): Env['NODE_ENV'] {
    return this.configService.get('NODE_ENV', { infer: true });
  }

  get port(): number {
    return this.configService.get('PORT', { infer: true });
  }

  /**
   * Bind interface for the HTTP server (EQCE-009). Defaults to loopback
   * from the env schema — only deployments that explicitly set HOST
   * (e.g. 0.0.0.0 behind a reverse proxy + auth) listen externally.
   */
  get graphql(): { playground: boolean; csrfPrevention: boolean } {
    const playground = this.configService.get('GRAPHQL_PLAYGROUND', { infer: true });
    return {
      playground: playground ?? this.nodeEnv !== 'production',
      csrfPrevention: this.configService.get('GRAPHQL_CSRF_PREVENTION', { infer: true }),
    };
  }

  get host(): string {
    return this.configService.get('HOST', { infer: true });
  }

  /**
   * Cerberus: JWT verification for inbound calls (jwksUrl/issuer/audience) and
   * the client_credentials grant EQ uses for its own outbound calls to
   * Calliope (tokenUrl + the deployment-default app; a client's stored app
   * wins over it — see CerberusTokenClient).
   */
  get cerberus(): {
    jwksUrl: string | undefined;
    issuer: string;
    audience: string;
    tokenUrl: string | undefined;
    defaultApp: { appId: string | undefined; appSecret: string | undefined };
    appScope: string;
  } {
    return {
      jwksUrl: this.configService.get('CERBERUS_JWKS_URL', { infer: true }),
      issuer: this.configService.get('CERBERUS_ISSUER', { infer: true }),
      audience: this.configService.get('CERBERUS_AUDIENCE', { infer: true }),
      tokenUrl: this.configService.get('CERBERUS_TOKEN_URL', { infer: true }),
      defaultApp: {
        appId: this.configService.get('CERBERUS_APP_ID', { infer: true }),
        appSecret: this.configService.get('CERBERUS_APP_SECRET', { infer: true }),
      },
      appScope: this.configService.get('CERBERUS_APP_SCOPE', { infer: true }),
    };
  }

  /** The Calliope content API. defaultBlogId applies only outside a client context (the CLI). */
  get calliope(): { baseUrl: string | undefined; timeoutMs: number; defaultBlogId: string | undefined } {
    return {
      baseUrl: this.configService.get('CALLIOPE_BASE_URL', { infer: true }),
      timeoutMs: this.configService.get('CALLIOPE_TIMEOUT_MS', { infer: true }),
      defaultBlogId: this.configService.get('CALLIOPE_BLOG_ID', { infer: true }),
    };
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.configService.get('LOG_LEVEL', { infer: true });
  }

  get llmProvider(): Env['LLM_PROVIDER'] {
    return this.configService.get('LLM_PROVIDER', { infer: true });
  }

  get anthropic(): { apiKey: string | undefined; model: string; baseUrl: string | undefined } {
    return {
      apiKey: this.configService.get('ANTHROPIC_API_KEY', { infer: true }),
      model: this.configService.get('ANTHROPIC_MODEL', { infer: true }),
      baseUrl: this.configService.get('ANTHROPIC_BASE_URL', { infer: true }),
    };
  }

  get searxng(): { baseUrl: string | undefined } {
    return { baseUrl: this.configService.get('SEARXNG_BASE_URL', { infer: true }) };
  }

  /** Key that encrypts secrets kept in the database; undefined disables storing them. */
  get secretsKey(): string | undefined {
    return this.configService.get('EQCE_SECRETS_KEY', { infer: true });
  }

  get databaseUrl(): string | undefined {
    return this.configService.get('DATABASE_URL', { infer: true });
  }
}
