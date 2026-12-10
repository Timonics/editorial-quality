/**
 * The pino transport for the current environment. Development gets human-readable output through
 * `pino-pretty`, but that is a dev dependency: the production image does not ship it. A deployment
 * that carries `NODE_ENV=development` (a values file copied from a dev environment) must not crash
 * on boot for want of a log prettifier, so when the module cannot be found this falls back to plain
 * JSON output, which is also what production logs.
 */
export type PinoTransport = { target: string; options: { singleLine: boolean } } | undefined;

type Resolve = (id: string) => string;

export function pinoTransportFor(nodeEnv: string | undefined, resolve: Resolve = (id) => require.resolve(id)): PinoTransport {
  if (nodeEnv !== 'development') return undefined;
  try {
    resolve('pino-pretty');
  } catch {
    // The logger is not built yet, so stderr is the only place to say this.
    process.stderr.write('[logging] NODE_ENV=development but pino-pretty is not installed; logging plain JSON instead\n');
    return undefined;
  }
  return { target: 'pino-pretty', options: { singleLine: true } };
}
