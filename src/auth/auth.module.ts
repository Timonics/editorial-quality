import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  JwksPrincipalProvider,
  JwtAuthGuard,
  PrincipalProvider,
  resolveAuthGuardOptions,
  ScopesGuard,
} from '@timonics/auth-guard';
import { AppConfigService } from '../config/app-config.service';
import { TenantGuard } from './tenant.guard';

/**
 * Cerberus authentication for the whole API, through @timonics/auth-guard.
 *
 * The package's AuthGuardModule.forRoot() needs its options when this file
 * is evaluated, before main.ts has loaded .env; so the principal provider is
 * built here from the validated AppConfigService instead, and the guards are
 * registered globally in order: verify the JWT (JwtAuthGuard), require a
 * tenant (TenantGuard), then check @Scopes() (ScopesGuard). Routes opt out
 * with @Public() (health checks).
 */
@Module({
  providers: [
    {
      provide: PrincipalProvider,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => {
        const { jwksUrl, issuer, audience } = config.cerberus;
        if (!jwksUrl) {
          throw new Error(
            'CERBERUS_JWKS_URL is not set: the EQ API authenticates every call with a Cerberus token ' +
              '(e.g. https://cerberus.example.com/.well-known/jwks.json).',
          );
        }
        return new JwksPrincipalProvider(resolveAuthGuardOptions({ jwksUrl, issuer, audience }));
      },
    },
    JwtAuthGuard,
    TenantGuard,
    ScopesGuard,
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: TenantGuard },
    { provide: APP_GUARD, useExisting: ScopesGuard },
  ],
})
export class AuthModule {}
