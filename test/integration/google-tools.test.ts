import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { connect, type TestClient, testConfig } from '../helpers/client.js';
import { json, type Route, type Site, startSite } from '../helpers/site.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../fixtures/google', name), 'utf8'));

const KEY = 'test-key-123';
const QUOTA_ERROR = {
  error: { code: 429, message: 'Quota exceeded for quota metric Queries.', status: 'RESOURCE_EXHAUSTED' },
};
const NOT_FOUND = { error: { code: 404, message: 'chrome ux report data not found', status: 'NOT_FOUND' } };

let site: Site;
let mcp: TestClient;

/** `apiKey: null` starts a server that has no API key. */
async function start(routes: Record<string, Route>, apiKey: string | null = KEY): Promise<void> {
  site = await startSite(routes);
  const config = testConfig({ googleApiKey: apiKey ?? undefined });
  config.endpoints.psi = site.url('/psi');
  config.endpoints.crux = site.url('/crux');
  mcp = await connect(config);
}

/** The JSON body of the request with the given index. */
const sentBody = (index: number): Record<string, unknown> =>
  JSON.parse(site.requests[index]?.body ?? '{}') as Record<string, unknown>;

afterEach(async () => {
  await mcp?.close();
  await site?.close();
});

describe('pagespeed', () => {
  it('gives the scores, the lab metrics and the field data', async () => {
    await start({ '/psi': json(fixture('psi.json')) });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({
      url: 'https://www.example.com/',
      final_url: 'https://www.example.com/',
      strategy: 'mobile',
      analysis_time: '2026-12-10T09:00:05.000Z',
      lighthouse_version: '13.0.1',
      scores: { performance: 46, accessibility: null, best_practices: null, seo: 92 },
      lab: { lcp_ms: 6234, cls: 0.083, tbt_ms: 488, fcp_ms: 2815, si_ms: 5121 },
      failed_audit_count: 3,
      field_scope: 'url',
      field: {
        overall: 'poor',
        lcp_ms: { p75: 4300, rating: 'poor' },
        inp_ms: { p75: 180, rating: 'good' },
        cls: { p75: 0.12, rating: 'needs_improvement' },
        fcp_ms: { p75: 1700, rating: 'good' },
        ttfb_ms: { p75: 950, rating: 'needs_improvement' },
      },
      origin_field: {
        overall: 'good',
        lcp_ms: { p75: 2400, rating: 'good' },
        inp_ms: null,
        cls: { p75: 0.05, rating: 'good' },
      },
    });
    const audits = result.data.failed_audits as Array<{ id: string }>;
    expect(audits.map((audit) => audit.id)).toEqual([
      'meta-description',
      'render-blocking-insight',
      'unused-javascript',
    ]);
  });

  it('sends the URL, the strategy and the categories, and keeps the key out of the URL', async () => {
    await start({ '/psi': json(fixture('psi.json')) });
    await mcp.call('pagespeed', {
      url: 'https://www.example.com/a?b=1&c=2',
      strategy: 'desktop',
      categories: ['seo', 'best-practices'],
      locale: 'tr',
    });
    const request = site.requests[0];
    const query = new URL(request?.path ?? '', site.origin).searchParams;
    expect(query.get('url')).toBe('https://www.example.com/a?b=1&c=2');
    expect(query.get('strategy')).toBe('DESKTOP');
    expect(query.getAll('category')).toEqual(['SEO', 'BEST_PRACTICES']);
    expect(query.get('locale')).toBe('tr');
    expect(query.has('key')).toBe(false);
    expect(request?.headers['x-goog-api-key']).toBe(KEY);
  });

  it('works with no API key', async () => {
    await start({ '/psi': json(fixture('psi.json')) }, null);
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(false);
    expect(site.requests[0]?.headers['x-goog-api-key']).toBeUndefined();
  });

  it('reports field data of the origin when the page has none', async () => {
    const body = fixture('psi.json') as { loadingExperience: Record<string, unknown> };
    body.loadingExperience.origin_fallback = true;
    await start({ '/psi': json(body) });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.data.field_scope).toBe('origin');
  });

  it('gives null field data when Google has none', async () => {
    const body = fixture('psi.json') as Record<string, unknown>;
    body.loadingExperience = { initial_url: 'https://www.example.com/' };
    delete body.originLoadingExperience;
    await start({ '/psi': json(body) });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.data).toMatchObject({ field: null, field_scope: null, origin_field: null });
  });

  it('returns GOOGLE_QUOTA_EXCEEDED for a 429 and tells how to set a key', async () => {
    await start({ '/psi': json(QUOTA_ERROR, 429) }, null);
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_QUOTA_EXCEEDED', retryable: true } });
    expect(result.text).toContain('SEO_PROBE_GOOGLE_API_KEY');
  });

  it('returns GOOGLE_API_ERROR with the message of Google and without the key', async () => {
    const body = { error: { code: 500, message: 'Lighthouse returned error: FAILED_DOCUMENT_REQUEST.' } };
    await start({ '/psi': json(body, 500) });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_API_ERROR' } });
    expect(result.text).toContain('FAILED_DOCUMENT_REQUEST');
    expect(result.text).not.toContain(KEY);
  });

  it('refuses a local address and names the lighthouse tool', async () => {
    await start({ '/psi': json(fixture('psi.json')) });
    for (const url of ['http://localhost:3000/', 'http://192.168.1.20/', 'http://shop.test/']) {
      const result = await mcp.call('pagespeed', { url });
      expect(result.isError).toBe(true);
      expect(result.data).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
      expect(result.text).toContain('lighthouse');
    }
    expect(site.requests).toHaveLength(0);
  });
});

describe('crux', () => {
  it('returns MISSING_GOOGLE_API_KEY when the key is absent', async () => {
    await start({ '/crux/records:queryRecord': json(fixture('crux-record.json')) }, null);
    const result = await mcp.call('crux', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'MISSING_GOOGLE_API_KEY' } });
    expect(result.text).toContain('SEO_PROBE_GOOGLE_API_KEY');
    expect(site.requests).toHaveLength(0);
  });

  it('gives the p75 values, the ratings and the shares of a page', async () => {
    await start({ '/crux/records:queryRecord': json(fixture('crux-record.json')) });
    const result = await mcp.call('crux', {
      url: 'https://www.example.com/?utm_source=x',
      form_factor: 'phone',
    });
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({
      found: true,
      scope: 'page',
      origin_fallback: false,
      key: { url: 'https://www.example.com/', origin: null, form_factor: 'phone' },
      collection_period: { first_date: '2026-11-09', last_date: '2026-12-06' },
      metrics: {
        lcp_ms: { p75: 2710, rating: 'needs_improvement', good: 0.701, needs_improvement: 0.199, poor: 0.1 },
        inp_ms: { p75: 140, rating: 'good', good: 0.9, needs_improvement: 0.07, poor: 0.03 },
        cls: { p75: 0.05, rating: 'good', good: 0.85, needs_improvement: 0.15, poor: 0 },
        fcp_ms: { p75: 1650, rating: 'good', good: 0.8, needs_improvement: 0.15, poor: 0.05 },
        ttfb_ms: { p75: 2100, rating: 'poor', good: 0.3, needs_improvement: 0.4, poor: 0.3 },
      },
      core_web_vitals_pass: false,
      history: null,
      note: null,
    });
    expect(sentBody(0)).toEqual({ url: 'https://www.example.com/?utm_source=x', formFactor: 'PHONE' });
    expect(site.requests[0]?.method).toBe('POST');
    expect(site.requests[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(site.requests[0]?.path).toBe('/crux/records:queryRecord');
  });

  it('uses the origin when the page has no data', async () => {
    const record = fixture('crux-record.json') as { record: { key: Record<string, unknown> } };
    record.record.key = { origin: 'https://www.example.com' };
    await start({
      '/crux/records:queryRecord': (_req, res) => {
        const body = sentBody(site.requests.length - 1);
        const found = 'origin' in body;
        res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(found ? record : NOT_FOUND));
      },
    });
    const result = await mcp.call('crux', { url: 'https://www.example.com/urun/kirmizi-hali' });
    expect(result.data).toMatchObject({
      found: true,
      scope: 'origin',
      origin_fallback: true,
      key: { url: null, origin: 'https://www.example.com', form_factor: null },
    });
    expect(sentBody(0)).toEqual({ url: 'https://www.example.com/urun/kirmizi-hali' });
    expect(sentBody(1)).toEqual({ origin: 'https://www.example.com' });
  });

  it('asks only for the origin with the scope origin', async () => {
    await start({ '/crux/records:queryRecord': json(NOT_FOUND, 404) });
    const result = await mcp.call('crux', { url: 'https://www.example.com/page', scope: 'origin' });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({
      found: false,
      metrics: null,
      core_web_vitals_pass: null,
      collection_period: null,
    });
    expect(result.data.note).toContain('no data');
    expect(site.requests).toHaveLength(1);
    expect(sentBody(0)).toEqual({ origin: 'https://www.example.com' });
  });

  it('gives the history with the latest period last', async () => {
    const record = fixture('crux-record.json') as { record: { key: Record<string, unknown> } };
    record.record.key = { origin: 'https://www.example.com' };
    await start({
      '/crux/records:queryRecord': json(record),
      '/crux/records:queryHistoryRecord': json(fixture('crux-history.json')),
    });
    const result = await mcp.call('crux', {
      url: 'https://www.example.com/',
      scope: 'origin',
      history: true,
    });
    expect(result.data.history).toEqual([
      {
        first_date: '2026-10-26',
        last_date: '2026-11-22',
        lcp_ms: 2900,
        inp_ms: 150,
        cls: 0.11,
        fcp_ms: null,
        ttfb_ms: null,
      },
      {
        first_date: '2026-11-02',
        last_date: '2026-11-29',
        lcp_ms: 2800,
        inp_ms: null,
        cls: 0.08,
        fcp_ms: null,
        ttfb_ms: null,
      },
      {
        first_date: '2026-11-09',
        last_date: '2026-12-06',
        lcp_ms: 2710,
        inp_ms: 140,
        cls: 0.05,
        fcp_ms: null,
        ttfb_ms: null,
      },
    ]);
  });

  it('passes the Core Web Vitals when LCP, INP and CLS are good', async () => {
    const record = fixture('crux-record.json') as {
      record: { metrics: Record<string, { percentiles: { p75: number | string } }> };
    };
    const lcp = record.record.metrics.largest_contentful_paint;
    if (lcp) lcp.percentiles.p75 = 2500;
    await start({ '/crux/records:queryRecord': json(record) });
    const result = await mcp.call('crux', { url: 'https://www.example.com/' });
    expect(result.data).toMatchObject({
      metrics: { lcp_ms: { rating: 'good' } },
      core_web_vitals_pass: true,
    });
  });

  it('returns GOOGLE_PERMISSION_DENIED when the key cannot use the API', async () => {
    const body = {
      error: {
        code: 403,
        message: 'Chrome UX Report API has not been used in project 123 before or it is disabled.',
        status: 'PERMISSION_DENIED',
      },
    };
    await start({ '/crux/records:queryRecord': json(body, 403) });
    const result = await mcp.call('crux', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_PERMISSION_DENIED' } });
    expect(result.text).not.toContain(KEY);
  });
});

describe('Google error text', () => {
  it('removes the API key from a long error message before it cuts the message', async () => {
    await start({
      '/psi': json(
        {
          error: { code: 400, message: `${'x'.repeat(292)}${KEY} is not valid`, status: 'INVALID_ARGUMENT' },
        },
        400,
      ),
    });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.isError).toBe(true);
    expect(`${JSON.stringify(result.data)}${result.text}`).not.toContain(KEY.slice(0, 6));
  });

  it('names a key for a different Google product as a cause when PageSpeed Insights refuses the key', async () => {
    await start({
      '/psi': json(
        { error: { code: 403, message: 'Requests to this API are blocked.', status: 'PERMISSION_DENIED' } },
        403,
      ),
    });
    const result = await mcp.call('pagespeed', { url: 'https://www.example.com/' });
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_PERMISSION_DENIED' } });
    const actions = (result.data.error as { next_actions: string[] }).next_actions.join(' ');
    expect(actions).toContain('GOOGLE_API_KEY');
    expect(actions).toContain('works with no key');
  });
});
