import { validate } from './env.validation';

describe('validate', () => {
  it('applies defaults in development', () => {
    const env = validate({ NODE_ENV: 'development' });

    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe('info');
    // EQCE-009: loopback is the default bind — external exposure is opt-in.
    expect(env.HOST).toBe('127.0.0.1');
  });

  it('rejects production without the Cerberus and Calliope settings', () => {
    for (const key of ['CERBERUS_JWKS_URL', 'CERBERUS_TOKEN_URL', 'CALLIOPE_BASE_URL', 'DATABASE_URL']) {
      expect(() => validate({ NODE_ENV: 'production' })).toThrow(new RegExp(key));
    }
  });

  it('accepts production when all required config is provided', () => {
    const env = validate({
      NODE_ENV: 'production',
      CERBERUS_JWKS_URL: 'https://cerberus.example.com/.well-known/jwks.json',
      CERBERUS_TOKEN_URL: 'https://cerberus.example.com/v1/oauth/token',
      CALLIOPE_BASE_URL: 'https://calliope.example.com',
      DATABASE_URL: 'postgresql://u:p@db.example.com:5432/eq_ce',
    });

    expect(env.CALLIOPE_BASE_URL).toBe('https://calliope.example.com');
    // Cerberus issuer/audience default to the values cerberus mints with; EQ asks
    // for content:write, which Calliope's write routes require.
    expect(env.CERBERUS_ISSUER).toBe('cerberus');
    expect(env.CERBERUS_AUDIENCE).toBe('cerberus-clients');
    expect(env.CERBERUS_APP_SCOPE).toBe('content:write');
    expect(env.CALLIOPE_TIMEOUT_MS).toBe(10000);
  });

  it('requires DATABASE_URL in production', () => {
    expect(() => validate({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL/);
  });

  describe('GraphQL landing page and CSRF settings', () => {
    it('leaves the landing page unset and CSRF prevention on by default', () => {
      const env = validate({ NODE_ENV: 'development' });
      expect(env.GRAPHQL_PLAYGROUND).toBeUndefined();
      expect(env.GRAPHQL_CSRF_PREVENTION).toBe(true);
    });

    it('reads "false" as false, not as a non-empty string', () => {
      const env = validate({
        NODE_ENV: 'development',
        GRAPHQL_PLAYGROUND: 'false',
        GRAPHQL_CSRF_PREVENTION: 'false',
      });
      expect(env.GRAPHQL_PLAYGROUND).toBe(false);
      expect(env.GRAPHQL_CSRF_PREVENTION).toBe(false);
    });

    it('rejects a value that is not true or false', () => {
      expect(() => validate({ NODE_ENV: 'development', GRAPHQL_PLAYGROUND: 'yes' })).toThrow(
        /GRAPHQL_PLAYGROUND/,
      );
    });
  });
});
