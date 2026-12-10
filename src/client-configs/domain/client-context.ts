import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The client (tenant + blog) an operation is running for, carried implicitly
 * through the async call chain so deep adapters (Calliope persona lookup, publish)
 * can use THAT client's own Cerberus app without every port method
 * growing a clientKey parameter. Entry points that know the client
 * (publish, persona, calibration, draft jobs) wrap their work in
 * {@link ClientSettings.runAs}; outside any context adapters fall back to the
 * deployment env defaults (CLI, legacy single-tenant setups).
 *
 * Dependency-free on purpose: importing this from adapters adds no Nest module edges.
 */
export interface ClientContextValue {
  readonly clientKey: string;
  /** The Calliope blog bound to this client (from its stored config). */
  readonly blogUuid: string | null;
  /** The client's own Cerberus app, when it has one stored. */
  readonly cerberusApp: { readonly appId: string | null; readonly appSecret: string | null } | null;
}

const storage = new AsyncLocalStorage<ClientContextValue>();

export const runInClientContext = <T>(value: ClientContextValue, fn: () => T): T => storage.run(value, fn);

/** The client the current async chain is running for, if an entry point established one. */
export const currentClientContext = (): ClientContextValue | undefined => storage.getStore();
