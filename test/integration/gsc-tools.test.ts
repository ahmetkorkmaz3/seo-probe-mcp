import { afterEach, describe, expect, it } from 'vitest';
import { createGoogleApi } from '../../src/google/api.js';
import { createAuth } from '../../src/google/auth.js';
import { connect, type TestClient, testConfig } from '../helpers/client.js';
import { json, type Route, type Site, startSite } from '../helpers/site.js';

const DOMAIN = 'sc-domain:example.com';
const DOMAIN_PATH = '/wm/sites/sc-domain%3Aexample.com';
const PREFIX = 'https://www.example.com/';
const PREFIX_PATH = '/wm/sites/https%3A%2F%2Fwww.example.com%2F';
const SITES_HINT = 'gsc_sites';

const QUERY_ROWS = {
  rows: [
    { keys: ['kırmızı halı'], clicks: 120, impressions: 2400, ctr: 0.05, position: 3.4567 },
    { keys: ['halı 160x230'], clicks: 30, impressions: 900, ctr: 0.033333333, position: 8.04 },
  ],
  responseAggregationType: 'byProperty',
};

let site: Site;
let mcp: TestClient;
const savedEnv = process.env.GOOGLE_APPLICATION_CREDENTIALS;

async function start(routes: Record<string, Route>): Promise<void> {
  site = await startSite(routes);
  const config = testConfig();
  config.endpoints.webmasters = site.url('/wm');
  config.endpoints.inspection = site.url('/insp');
  const auth = { headers: async () => ({ authorization: 'Bearer test-token' }) };
  mcp = await connect(config, {
    google: createGoogleApi(config, { auth }),
    now: () => new Date('2026-12-10T08:00:00Z'),
  });
}

const sentBody = (index: number): Record<string, unknown> =>
  JSON.parse(site.requests[index]?.body ?? '{}') as Record<string, unknown>;

afterEach(async () => {
  await mcp?.close();
  await site?.close();
  if (savedEnv === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  else process.env.GOOGLE_APPLICATION_CREDENTIALS = savedEnv;
});

describe('gsc_sites', () => {
  it('lists the properties with their type and sends the credentials', async () => {
    await start({
      '/wm/sites': json({
        siteEntry: [
          { siteUrl: DOMAIN, permissionLevel: 'siteOwner' },
          { siteUrl: PREFIX, permissionLevel: 'siteFullUser' },
          { siteUrl: 'https://old.example.com/', permissionLevel: 'siteUnverifiedUser' },
        ],
      }),
    });
    const result = await mcp.call('gsc_sites');
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({
      sites: [
        { site_url: DOMAIN, type: 'domain', permission_level: 'siteOwner', usable: true },
        { site_url: PREFIX, type: 'url_prefix', permission_level: 'siteFullUser', usable: true },
        {
          site_url: 'https://old.example.com/',
          type: 'url_prefix',
          permission_level: 'siteUnverifiedUser',
          usable: false,
        },
      ],
      count: 3,
      truncated: false,
    });
    expect(site.requests[0]?.headers.authorization).toBe('Bearer test-token');
  });

  it('gives an empty list for an account with no property', async () => {
    await start({ '/wm/sites': json({}) });
    const result = await mcp.call('gsc_sites');
    expect(result.data).toEqual({ sites: [], count: 0, truncated: false });
  });

  it('shows the first 500 properties of a larger account and sets the truncated flag', async () => {
    const siteEntry = Array.from({ length: 502 }, (_, index) => ({
      siteUrl: `https://site-${index}.example.com/`,
      permissionLevel: 'siteOwner',
    }));
    await start({ '/wm/sites': json({ siteEntry }) });
    const result = await mcp.call('gsc_sites');
    const data = result.data as { sites: unknown[]; count: number; truncated: boolean };
    expect(data.sites).toHaveLength(500);
    expect(data.count).toBe(502);
    expect(data.truncated).toBe(true);
  });
});

describe('gsc_query', () => {
  it('uses the last 28 days that end 3 days before today, and the query dimension', async () => {
    await start({ [`${DOMAIN_PATH}/searchAnalytics/query`]: json(QUERY_ROWS) });
    const result = await mcp.call('gsc_query', { site_url: DOMAIN });
    expect(result.isError).toBe(false);
    expect(sentBody(0)).toEqual({
      startDate: '2026-11-10',
      endDate: '2026-12-07',
      dimensions: ['query'],
      type: 'web',
      rowLimit: 25,
      startRow: 0,
      dataState: 'final',
    });
    expect(site.requests[0]?.method).toBe('POST');
    expect(result.data).toEqual({
      site_url: DOMAIN,
      start_date: '2026-11-10',
      end_date: '2026-12-07',
      dimensions: ['query'],
      search_type: 'web',
      rows: [
        { keys: ['kırmızı halı'], clicks: 120, impressions: 2400, ctr: 0.05, position: 3.5 },
        { keys: ['halı 160x230'], clicks: 30, impressions: 900, ctr: 0.0333, position: 8 },
      ],
      row_count: 2,
      rows_total: { clicks: 150, impressions: 3300 },
      more_rows: false,
      aggregation_type: 'byProperty',
    });
  });

  it('maps the filters to one filter group and sends the other inputs', async () => {
    await start({ [`${PREFIX_PATH}/searchAnalytics/query`]: json({ rows: [] }) });
    const result = await mcp.call('gsc_query', {
      site_url: 'https://www.example.com',
      start_date: '2026-10-01',
      end_date: '2026-10-31',
      dimensions: ['page', 'device'],
      filters: [
        { dimension: 'page', operator: 'contains', expression: '/urun/' },
        { dimension: 'country', expression: 'tur' },
      ],
      search_type: 'image',
      row_limit: 2,
      start_row: 10,
      data_state: 'all',
    });
    expect(result.isError).toBe(false);
    expect(sentBody(0)).toEqual({
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      dimensions: ['page', 'device'],
      type: 'image',
      rowLimit: 2,
      startRow: 10,
      dataState: 'all',
      dimensionFilterGroups: [
        {
          groupType: 'and',
          filters: [
            { dimension: 'page', operator: 'contains', expression: '/urun/' },
            { dimension: 'country', operator: 'equals', expression: 'tur' },
          ],
        },
      ],
    });
    expect(result.data).toMatchObject({ site_url: PREFIX, rows: [], row_count: 0, more_rows: false });
  });

  it('sets more_rows when the result is as long as row_limit', async () => {
    await start({ [`${DOMAIN_PATH}/searchAnalytics/query`]: json(QUERY_ROWS) });
    const result = await mcp.call('gsc_query', { site_url: DOMAIN, row_limit: 2 });
    expect(result.data.more_rows).toBe(true);
  });

  it('gives the totals of the property for an empty dimension list', async () => {
    const totals = { rows: [{ clicks: 500, impressions: 10000, ctr: 0.05, position: 12.34 }] };
    await start({ [`${DOMAIN_PATH}/searchAnalytics/query`]: json(totals) });
    const result = await mcp.call('gsc_query', { site_url: DOMAIN, dimensions: [] });
    expect(sentBody(0).dimensions).toBeUndefined();
    expect(result.data.rows).toEqual([
      { keys: [], clicks: 500, impressions: 10000, ctr: 0.05, position: 12.3 },
    ]);
  });

  it.each([['example.com'], ['www.example.com/'], ['sc-domain:'], ['ftp://example.com/']])(
    'refuses the site_url %s before a call and names gsc_sites',
    async (siteUrl) => {
      await start({});
      const result = await mcp.call('gsc_query', { site_url: siteUrl });
      expect(result.isError).toBe(true);
      expect(result.data).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
      expect(result.text).toContain(SITES_HINT);
      expect(site.requests).toHaveLength(0);
    },
  );

  it('refuses a start date that is after the end date', async () => {
    await start({});
    const result = await mcp.call('gsc_query', {
      site_url: DOMAIN,
      start_date: '2026-11-02',
      end_date: '2026-11-01',
    });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect(site.requests).toHaveLength(0);
  });

  it('returns GOOGLE_PERMISSION_DENIED for a 403 and names gsc_sites', async () => {
    const body = {
      error: {
        code: 403,
        message: "User does not have sufficient permission for site 'sc-domain:example.com'.",
        errors: [{ reason: 'forbidden', domain: 'global' }],
      },
    };
    await start({ [`${DOMAIN_PATH}/searchAnalytics/query`]: json(body, 403) });
    const result = await mcp.call('gsc_query', { site_url: DOMAIN });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_PERMISSION_DENIED' } });
    expect(result.text).toContain(SITES_HINT);
    expect(result.text).toContain('sufficient permission');
  });

  it('returns GOOGLE_QUOTA_EXCEEDED for a 403 with a quota reason', async () => {
    const body = { error: { code: 403, message: 'Quota exceeded.', errors: [{ reason: 'quotaExceeded' }] } };
    await start({ [`${DOMAIN_PATH}/searchAnalytics/query`]: json(body, 403) });
    const result = await mcp.call('gsc_query', { site_url: DOMAIN });
    expect(result.data).toMatchObject({ error: { code: 'GOOGLE_QUOTA_EXCEEDED', retryable: true } });
  });
});

describe('gsc_inspect', () => {
  it('gives the index state of a URL', async () => {
    await start({
      '/insp/urlInspection/index:inspect': json({
        inspectionResult: {
          inspectionResultLink: 'https://search.google.com/search-console/inspect?resource_id=x',
          indexStatusResult: {
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
            robotsTxtState: 'ALLOWED',
            indexingState: 'INDEXING_ALLOWED',
            pageFetchState: 'SUCCESSFUL',
            lastCrawlTime: '2026-12-05T04:12:00Z',
            crawledAs: 'MOBILE',
            googleCanonical: 'https://www.example.com/urun/kirmizi-hali',
            userCanonical: 'https://www.example.com/urun/kirmizi-hali',
            sitemap: ['https://www.example.com/sitemap.xml'],
            referringUrls: ['https://www.example.com/'],
          },
          richResultsResult: {
            verdict: 'FAIL',
            detectedItems: [
              {
                richResultType: 'Product snippets',
                items: [
                  {
                    name: 'Kırmızı Halı',
                    issues: [{ issueMessage: 'Missing field "review"', severity: 'WARNING' }],
                  },
                ],
              },
              { richResultType: 'Breadcrumbs', items: [{ name: 'Unnamed item' }] },
            ],
          },
        },
      }),
    });
    const result = await mcp.call('gsc_inspect', {
      site_url: DOMAIN,
      url: 'https://www.example.com/urun/kirmizi-hali',
    });
    expect(result.isError).toBe(false);
    expect(sentBody(0)).toEqual({
      inspectionUrl: 'https://www.example.com/urun/kirmizi-hali',
      siteUrl: DOMAIN,
      languageCode: 'en-US',
    });
    expect(result.data).toEqual({
      site_url: DOMAIN,
      url: 'https://www.example.com/urun/kirmizi-hali',
      inspection_link: 'https://search.google.com/search-console/inspect?resource_id=x',
      verdict: 'PASS',
      coverage_state: 'Submitted and indexed',
      robots_txt_state: 'ALLOWED',
      indexing_state: 'INDEXING_ALLOWED',
      page_fetch_state: 'SUCCESSFUL',
      last_crawl_time: '2026-12-05T04:12:00Z',
      crawled_as: 'MOBILE',
      google_canonical: 'https://www.example.com/urun/kirmizi-hali',
      user_canonical: 'https://www.example.com/urun/kirmizi-hali',
      canonical_match: true,
      sitemaps: ['https://www.example.com/sitemap.xml'],
      referring_urls: ['https://www.example.com/'],
      rich_results: {
        verdict: 'FAIL',
        detected_types: ['Product snippets', 'Breadcrumbs'],
        issues: [{ type: 'Product snippets', severity: 'WARNING', message: 'Missing field "review"' }],
      },
    });
  });

  it('gives null fields for a URL that Google does not know', async () => {
    await start({
      '/insp/urlInspection/index:inspect': json({
        inspectionResult: {
          indexStatusResult: { verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' },
        },
      }),
    });
    const result = await mcp.call('gsc_inspect', { site_url: PREFIX, url: 'https://www.example.com/yeni' });
    expect(result.data).toMatchObject({
      verdict: 'NEUTRAL',
      coverage_state: 'URL is unknown to Google',
      last_crawl_time: null,
      google_canonical: null,
      canonical_match: null,
      sitemaps: [],
      rich_results: null,
    });
  });
});

describe('gsc_sitemaps', () => {
  it('lists the submitted sitemaps with numbers', async () => {
    await start({
      [`${DOMAIN_PATH}/sitemaps`]: json({
        sitemap: [
          {
            path: 'https://www.example.com/sitemap.xml',
            lastSubmitted: '2026-11-01T10:00:00.000Z',
            lastDownloaded: '2026-12-09T03:00:00.000Z',
            isPending: false,
            isSitemapsIndex: true,
            type: 'sitemap',
            warnings: '2',
            errors: '0',
            contents: [
              { type: 'web', submitted: '1250', indexed: '0' },
              { type: 'image', submitted: '300', indexed: '0' },
            ],
          },
        ],
      }),
    });
    const result = await mcp.call('gsc_sitemaps', { site_url: DOMAIN });
    expect(result.data).toEqual({
      site_url: DOMAIN,
      sitemaps: [
        {
          path: 'https://www.example.com/sitemap.xml',
          type: 'sitemap',
          is_index: true,
          is_pending: false,
          last_submitted: '2026-11-01T10:00:00.000Z',
          last_downloaded: '2026-12-09T03:00:00.000Z',
          errors: 0,
          warnings: 2,
          contents: [
            { type: 'web', submitted: 1250 },
            { type: 'image', submitted: 300 },
          ],
        },
      ],
      count: 1,
    });
  });
});

describe('credentials', () => {
  it('starts the server and lists the tools with no credentials', async () => {
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/nonexistent/seo-probe-credentials.json';
    site = await startSite({});
    mcp = await connect(testConfig());
    const { tools } = await mcp.client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['gsc_sites', 'gsc_query', 'gsc_inspect', 'gsc_sitemaps']),
    );
  });

  it('returns MISSING_GOOGLE_CREDENTIALS when the credentials file does not exist', async () => {
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/nonexistent/seo-probe-credentials.json';
    site = await startSite({});
    const config = testConfig();
    config.endpoints.webmasters = site.url('/wm');
    mcp = await connect(config);
    const result = await mcp.call('gsc_sites');
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'MISSING_GOOGLE_CREDENTIALS' } });
    expect(result.text).toContain('gcloud auth application-default login');
    expect(site.requests).toHaveLength(0);
  });

  it('returns MISSING_GOOGLE_CREDENTIALS when Google refuses the stored credentials', async () => {
    const auth = createAuth({
      load: async () => ({
        getRequestHeaders: async () => {
          throw new Error('invalid_grant: reauth related error (invalid_rapt)');
        },
      }),
    });
    await expect(auth.headers('https://www.googleapis.com/webmasters/v3/sites')).rejects.toMatchObject({
      code: 'MISSING_GOOGLE_CREDENTIALS',
      message: expect.stringContaining('invalid_grant'),
    });
  });

  it('returns FETCH_FAILED when the network stops the call for a token', async () => {
    const auth = createAuth({
      load: async () => ({
        getRequestHeaders: async () => {
          throw Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com'), {
              code: 'ENOTFOUND',
            }),
          });
        },
      }),
    });
    await expect(auth.headers('https://www.googleapis.com/webmasters/v3/sites')).rejects.toMatchObject({
      code: 'FETCH_FAILED',
      retryable: true,
    });
  });

  it('gives the headers of the auth library as a plain object', async () => {
    const auth = createAuth({
      load: async () => ({
        getRequestHeaders: async () =>
          new Headers({ Authorization: 'Bearer abc', 'x-goog-user-project': 'my-project' }),
      }),
    });
    await expect(auth.headers('https://www.googleapis.com/webmasters/v3/sites')).resolves.toEqual({
      authorization: 'Bearer abc',
      'x-goog-user-project': 'my-project',
    });
  });
});
