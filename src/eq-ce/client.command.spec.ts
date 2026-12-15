import { CLIENT_APP_SECRET_ENV, clientSetInput } from './client.command';

describe('clientSetInput', () => {
  it('maps the identity flags and leaves unset ones out', () => {
    expect(clientSetInput({ tenant: 'org_1', blog: 'b-1', domain: 'wideangle.example' }, {})).toEqual({
      tenantId: 'org_1',
      blogUuid: 'b-1',
      domain: 'wideangle.example',
    });
    expect(clientSetInput({ domain: 'x.example' }, {})).toEqual({ domain: 'x.example' });
  });

  it('takes the app secret from the environment, never from flags', () => {
    expect(clientSetInput({ cerberusAppId: 'app_1' }, { [CLIENT_APP_SECRET_ENV]: ' s3cret ' })).toEqual({
      cerberusApp: { appId: 'app_1', appSecret: 's3cret' },
    });
    expect(clientSetInput({ cerberusAppId: 'app_1' }, {})).toEqual({ cerberusApp: { appId: 'app_1' } });
  });

  it('refuses a secret without an app id', () => {
    expect(() => clientSetInput({}, { [CLIENT_APP_SECRET_ENV]: 's' })).toThrow(/--cerberus-app-id/);
  });
});
