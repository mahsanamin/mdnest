import { describe, expect, it } from 'vitest';
import { whatsNewUrl } from '../whatsNew.js';

const upstream = { version: '4.8.20', url: 'https://github.com/mahsanamin/mdnest/releases/tag/v4.8.20' };

describe('whatsNewUrl', () => {
  it('puts the running version after the # so it is not sent to the site', () => {
    expect(whatsNewUrl(upstream, '4.8.18')).toBe('https://mdnest.dev/whats-new#from=4.8.18');
    const url = new URL(whatsNewUrl(upstream, '4.8.18'));
    expect(url.search).toBe('');
    expect(url.pathname).toBe('/whats-new');
  });

  it('accepts a leading v and a development build', () => {
    expect(whatsNewUrl(upstream, 'v4.8.18')).toBe('https://mdnest.dev/whats-new#from=4.8.18');
    expect(whatsNewUrl(upstream, '4.8.21-dev')).toBe('https://mdnest.dev/whats-new#from=4.8.21-dev');
  });

  it('links to the page without a version when the running version is not one', () => {
    for (const v of ['', undefined, 'dev', '4.8', '4.8.18&x=1', '4.8.18 <b>']) {
      expect(whatsNewUrl(upstream, v)).toBe('https://mdnest.dev/whats-new');
    }
  });

  it('gives no link when updates are checked against a fork', () => {
    const fork = { version: '9.0.0', url: 'https://github.com/someone/mdnest/releases/tag/v9.0.0' };
    expect(whatsNewUrl(fork, '4.8.18')).toBe('');
    expect(whatsNewUrl({ version: '4.8.20', url: 'https://github.com/mahsanamin/mdnest-fork/releases/tag/v1' }, '4.8.18')).toBe('');
    expect(whatsNewUrl({ version: '4.8.20' }, '4.8.18')).toBe('');
    expect(whatsNewUrl(null, '4.8.18')).toBe('');
  });
});
