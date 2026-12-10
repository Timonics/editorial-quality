import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuardError, getRequest, PUBLIC_KEY, type Principal } from '@timonics/auth-guard';

/**
 * Every EQ operation is scoped to a tenant, and the tenant is the token's
 * Cerberus organization (`org` claim). A token without one (e.g. an app
 * registered without a default organization) authenticates but can reach
 * nothing, so it is refused here once instead of in every resolver.
 * Runs after JwtAuthGuard; @Public() routes are skipped.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const principal = (getRequest(context) as { user?: Principal }).user;
    if (!principal?.orgId) {
      throw new AuthGuardError(
        'authorization.org.missing',
        403,
        'This token is not bound to a Cerberus organization; EQ needs one to know whose clients and drafts to use.',
      );
    }
    return true;
  }
}
