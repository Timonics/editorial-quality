import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Public, type Principal } from '@timonics/auth-guard';
import { TenantGuard } from './tenant.guard';

class Resolver {
  @Public()
  open(): void {
    /* noop */
  }

  closed(): void {
    /* noop */
  }
}

const principal = (orgId: string): Principal => ({
  subjectId: 'app-1',
  orgId,
  role: null,
  scopes: [],
  tokenType: 'app',
  expiresAt: new Date(Date.now() + 60_000),
});

/** A GraphQL resolver context ([root, args, { req }, info]) — what EQ's guards see. */
function gqlContext(user: Principal | undefined, handler: 'open' | 'closed'): ExecutionContext {
  const args = [{}, {}, { req: { headers: {}, user } }, {}];
  return {
    getType: () => 'graphql',
    getHandler: () => Reflect.get(new Resolver(), handler) as object,
    getClass: () => Resolver,
    getArgByIndex: (i: number) => args[i],
  } as unknown as ExecutionContext;
}

describe('TenantGuard', () => {
  const guard = new TenantGuard(new Reflector());

  it('passes a principal bound to an organization', () => {
    expect(guard.canActivate(gqlContext(principal('org-1'), 'closed'))).toBe(true);
  });

  it('refuses a token with no organization (403 authorization.org.missing, GraphQL extensions set)', () => {
    let thrown: unknown;
    try {
      guard.canActivate(gqlContext(principal(''), 'closed'));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: 'authorization.org.missing',
      status: 403,
      extensions: { code: 'authorization.org.missing', status: 403 },
    });
  });

  it('skips @Public() routes, which carry no principal at all', () => {
    expect(guard.canActivate(gqlContext(undefined, 'open'))).toBe(true);
  });
});
