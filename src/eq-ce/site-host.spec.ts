import { deriveSiteHost } from './site-host';

describe('deriveSiteHost', () => {
  it('strips the sc-domain: prefix', () => {
    expect(deriveSiteHost('sc-domain:example.com')).toBe('example.com');
  });
  it('takes the hostname of a full URL', () => {
    expect(deriveSiteHost('https://example.com/blog')).toBe('example.com');
  });
  it('returns a bare host unchanged', () => {
    expect(deriveSiteHost('example.com')).toBe('example.com');
  });
});
