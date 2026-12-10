import { describe, expect, it } from 'vitest';
import { assertUrlAllowed, classifyAddress } from '../../src/net/guard.js';

const publicLookup = async () => ['93.184.216.34'];

describe('classifyAddress', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['10.0.0.1', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.1.20', 'private'],
    ['169.254.169.254', 'private'],
    ['100.64.0.1', 'private'],
    ['0.0.0.0', 'private'],
    ['224.0.0.1', 'private'],
    ['::ffff:10.0.0.1', 'private'],
    ['::ffff:a00:1', 'private'],
    ['fc00::1', 'private'],
    ['fd12:3456::1', 'private'],
    ['fe80::1', 'private'],
    ['fe80::1%en0', 'private'],
    ['::', 'private'],
    ['93.184.216.34', 'public'],
    ['172.15.0.1', 'public'],
    ['172.32.0.1', 'public'],
    ['2606:4700:4700::1111', 'public'],
    ['::ffff:93.184.216.34', 'public'],
  ])('classifies %s as %s', (ip, expected) => {
    expect(classifyAddress(ip)).toBe(expected);
  });

  it('treats text that is not an address as private', () => {
    expect(classifyAddress('not-an-ip')).toBe('private');
  });
});

describe('assertUrlAllowed', () => {
  it('returns the parsed URL for a public host', async () => {
    const url = await assertUrlAllowed('https://example.com/a?b=1', {
      allowPrivate: false,
      lookup: publicLookup,
    });
    expect(url.href).toBe('https://example.com/a?b=1');
  });

  it.each(['ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', ''])(
    'refuses %j with INVALID_URL',
    async (raw) => {
      await expect(
        assertUrlAllowed(raw, { allowPrivate: false, lookup: publicLookup }),
      ).rejects.toMatchObject({
        code: 'INVALID_URL',
      });
    },
  );

  it('refuses a URL that carries credentials', async () => {
    await expect(
      assertUrlAllowed('https://user:secret@example.com/', { allowPrivate: false, lookup: publicLookup }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('refuses a private address', async () => {
    await expect(assertUrlAllowed('http://10.0.0.5/', { allowPrivate: false })).rejects.toMatchObject({
      code: 'HOST_NOT_ALLOWED',
    });
    await expect(
      assertUrlAllowed('http://169.254.169.254/latest/meta-data/', { allowPrivate: false }),
    ).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
  });

  it('refuses a host name when one of its addresses is private', async () => {
    const lookup = async () => ['93.184.216.34', '10.0.0.1'];
    await expect(
      assertUrlAllowed('https://rebind.example/', { allowPrivate: false, lookup }),
    ).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
  });

  it('accepts a private address when allowPrivate is on', async () => {
    const url = await assertUrlAllowed('http://10.0.0.5/', { allowPrivate: true });
    expect(url.hostname).toBe('10.0.0.5');
  });

  it('accepts loopback without allowPrivate', async () => {
    await expect(assertUrlAllowed('http://127.0.0.1:3000/', { allowPrivate: false })).resolves.toBeInstanceOf(
      URL,
    );
    await expect(assertUrlAllowed('http://[::1]:3000/', { allowPrivate: false })).resolves.toBeInstanceOf(
      URL,
    );
    const lookup = async () => ['127.0.0.1', '::1'];
    await expect(
      assertUrlAllowed('http://localhost:3100/en', { allowPrivate: false, lookup }),
    ).resolves.toBeInstanceOf(URL);
  });

  it('reports a failed DNS lookup as FETCH_FAILED', async () => {
    const lookup = async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND nope.invalid'), { code: 'ENOTFOUND' });
    };
    await expect(
      assertUrlAllowed('https://nope.invalid/', { allowPrivate: false, lookup }),
    ).rejects.toMatchObject({ code: 'FETCH_FAILED' });
  });
});
