import { afterEach, describe, expect, it } from 'vitest';
import { createHttpClient } from '../../src/net/fetch.js';
import { type Site, startSite } from '../helpers/site.js';

const BASE = { allowPrivate: false, fetchTimeoutMs: 2000, maxBodyBytes: 100_000 };

let site: Site | undefined;
afterEach(async () => {
  await site?.close();
  site = undefined;
});

describe('HttpClient.get', () => {
  it('returns the status, the body and the content type', async () => {
    site = await startSite({ '/': { body: '<h1>Merhaba</h1>' } });
    const page = await createHttpClient(BASE).get(site.url('/'));
    expect(page.status).toBe(200);
    expect(page.body.toString('utf8')).toBe('<h1>Merhaba</h1>');
    expect(page.contentType).toBe('text/html; charset=utf-8');
    expect(page.redirects).toEqual([]);
    expect(page.finalUrl).toBe(site.url('/'));
    expect(page.truncated).toBe(false);
  });

  it('records each redirect hop and resolves a relative Location', async () => {
    site = await startSite({
      '/a': { status: 301, headers: { location: '/b' } },
      '/b': { status: 302, headers: { location: 'final?x=1' } },
      '/final?x=1': { body: 'done' },
    });
    const page = await createHttpClient(BASE).get(site.url('/a'));
    expect(page.redirects).toEqual([
      { url: site.url('/a'), status: 301 },
      { url: site.url('/b'), status: 302 },
    ]);
    expect(page.url).toBe(site.url('/a'));
    expect(page.finalUrl).toBe(site.url('/final?x=1'));
    expect(page.status).toBe(200);
  });

  it('returns a 404 as a result, not as an error', async () => {
    site = await startSite({});
    const page = await createHttpClient(BASE).get(site.url('/missing'));
    expect(page.status).toBe(404);
  });

  it('refuses a redirect hop to a private address', async () => {
    site = await startSite({ '/out': { status: 302, headers: { location: 'http://10.1.2.3/admin' } } });
    await expect(createHttpClient(BASE).get(site.url('/out'))).rejects.toMatchObject({
      code: 'HOST_NOT_ALLOWED',
    });
  });

  it('stops a redirect loop with TOO_MANY_REDIRECTS', async () => {
    site = await startSite({ '/loop': { status: 302, headers: { location: '/loop' } } });
    await expect(createHttpClient(BASE).get(site.url('/loop'))).rejects.toMatchObject({
      code: 'TOO_MANY_REDIRECTS',
    });
    expect(site.requests.length).toBe(11);
  });

  it('stops a slow response with TIMEOUT', async () => {
    site = await startSite({
      '/slow': (_req, res) => {
        setTimeout(() => res.end('late'), 1500);
      },
    });
    await expect(createHttpClient(BASE).get(site.url('/slow'), { timeoutMs: 100 })).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });
  });

  it('gives the part of a slow body that came before the time limit, when the caller asks for it', async () => {
    site = await startSite({
      '/slow-body': (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.write('<urlset><url><loc>https://x.test/a</loc></url>');
        // The response never ends.
      },
    });
    const client = createHttpClient({ allowPrivate: false, fetchTimeoutMs: 5000, maxBodyBytes: 1000 });
    const page = await client.get(site.url('/slow-body'), { timeoutMs: 300, partialOnTimeout: true });
    expect(page.status).toBe(200);
    expect(page.truncated).toBe(true);
    expect(page.body.toString('utf8')).toBe('<urlset><url><loc>https://x.test/a</loc></url>');
    await expect(client.get(site.url('/slow-body'), { timeoutMs: 300 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('cuts a body at the size cap and sets truncated', async () => {
    site = await startSite({ '/big': { body: 'x'.repeat(50_000) } });
    const page = await createHttpClient(BASE).get(site.url('/big'), { maxBytes: 1000 });
    expect(page.truncated).toBe(true);
    expect(page.body.length).toBe(1000);
  });

  it('sends the default user agent, and a preset when the caller selects one', async () => {
    site = await startSite({ '/': { body: 'ok' } });
    const http = createHttpClient(BASE);
    await http.get(site.url('/'));
    await http.get(site.url('/'), { userAgent: 'googlebot' });
    expect(site.requests[0]?.headers['user-agent']).toMatch(/^seo-probe-mcp\/\d+\.\d+\.\d+ /);
    expect(site.requests[1]?.headers['user-agent']).toContain('Googlebot/2.1');
  });

  it('reports a refused connection as FETCH_FAILED', async () => {
    site = await startSite({});
    const dead = site.url('/');
    await site.close();
    site = undefined;
    await expect(createHttpClient(BASE).get(dead)).rejects.toMatchObject({ code: 'FETCH_FAILED' });
  });
});
