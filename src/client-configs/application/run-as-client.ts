import { Logger } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { ClientRegistry } from './client-registry.service';
import { ClientSettings } from './client-settings.service';

/** Which client an operation is for: its key, or just its Calliope blog (one client per tenant + blog). */
export type ClientTarget = string | { clientKey?: string; blogUuid?: string } | undefined;

const logger = new Logger('runAsClient');

/** Log-once guard: a wiring failure must be loud but must not spam every call. */
const warned = new Set<string>();

/**
 * Run `fn` inside the given client's context (its own Cerberus app and blog for
 * Calliope persona/publish calls — see client-context.ts). ClientSettings and
 * ClientRegistry are looked up lazily through the ModuleRef, not injected,
 * because several callers sit on an import cycle with ClientConfigsModule.
 *
 * Failure policy (Sentinel review CRITICAL/WARN — this helper is the hot path
 * of all per-client routing, so silent fallbacks are dangerous):
 * - No target, or no ModuleRef (unit tests, CLI): `fn` runs un-scoped and the
 *   deployment env defaults apply. The ONLY branch that runs un-scoped when a
 *   target was actually given is "target names no client at all" (a blogUuid
 *   no client config owns) — the documented single-tenant behavior.
 * - A registry/store FAILURE (DB blip, resolution error) PROPAGATES: it must
 *   never be swallowed into "no client found", because that turns a
 *   client-scoped operation into the legacy env-scoped path — e.g. a publish
 *   minting the deployment Cerberus app and shipping to the deployment-wide
 *   blog instead of the client's.
 * - A provider that cannot be resolved through the ModuleRef (a Nest wiring
 *   regression) is logged once and treated as missing — loud, not silent.
 * - A client that RESOLVED but whose settings provider is missing is likewise
 *   logged once before the env fallback, so the downgrade is visible.
 */
export const runAsClient = async <T>(
  moduleRef: ModuleRef | undefined,
  target: ClientTarget,
  fn: () => Promise<T>,
): Promise<T> => {
  if (!target || !moduleRef) return fn();
  const { clientKey, blogUuid } = typeof target === 'string' ? { clientKey: target, blogUuid: undefined } : target;
  const get = <C>(token: new (...args: never[]) => C): C | null => {
    try {
      return moduleRef.get(token, { strict: false }) ?? null;
    } catch (error) {
      if (!warned.has(token.name)) {
        warned.add(token.name);
        logger.warn(
          `${token.name} is not resolvable through the ModuleRef (${(error as Error).message}) — ` +
            'client-scoped calls degrade to the deployment env; check the module imports',
        );
      }
      return null;
    }
  };
  let key = clientKey;
  if (!key && blogUuid) {
    // No catch: a store failure must fail the operation, not silently fall
    // through to the env-scoped path (which would mis-ship to the deployment blog).
    key = (await get(ClientRegistry)?.findByBlogUuid(blogUuid))?.clientKey;
  }
  if (!key) return fn();
  const settings = get(ClientSettings);
  if (!settings && !warned.has('env-fallback')) {
    warned.add('env-fallback');
    logger.warn(
      `Client "${key}" resolved but ClientSettings is unavailable — running un-scoped with the deployment env; ` +
        'this should not happen in a booted app (check the module imports)',
    );
  }
  return settings ? settings.runAs(key, fn) : fn();
};
