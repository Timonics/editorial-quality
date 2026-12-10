import { pinoTransportFor } from './pino-transport';

const found = (): string => '/node_modules/pino-pretty/index.js';
const missing = (): string => {
  throw new Error("Cannot find module 'pino-pretty'");
};

describe('pinoTransportFor', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });
  afterEach(() => warn.mockRestore());

  it('pretty-prints in development when pino-pretty is installed', () => {
    expect(pinoTransportFor('development', found)).toEqual({ target: 'pino-pretty', options: { singleLine: true } });
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to plain JSON, and says so, when development has no pino-pretty (the production image)', () => {
    expect(pinoTransportFor('development', missing)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pino-pretty is not installed'));
  });

  it('logs plain JSON outside development, without looking for pino-pretty', () => {
    const resolve = jest.fn(found);
    expect(pinoTransportFor('production', resolve)).toBeUndefined();
    expect(pinoTransportFor('test', resolve)).toBeUndefined();
    expect(pinoTransportFor(undefined, resolve)).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('really resolves pino-pretty in this repo, where it is a dev dependency', () => {
    // pino-pretty is a devDependency, so this only holds where dev deps are installed
    // (e.g. npm ci --omit=dev in a production-image-like CI leaves it unresolvable).
    let resolved = true;
    try {
      require.resolve('pino-pretty');
    } catch {
      resolved = false;
    }
    if (!resolved) {
      expect(pinoTransportFor('development')).toBeUndefined();
      return;
    }
    expect(pinoTransportFor('development')).toEqual({ target: 'pino-pretty', options: { singleLine: true } });
  });
});
