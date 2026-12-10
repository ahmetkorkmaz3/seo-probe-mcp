import type { AuthProvider } from './auth.js';
import { googleCall } from './http.js';
import type { GoogleContext } from './psi.js';

export interface GscContext extends GoogleContext {
  auth: AuthProvider;
}

export interface InspectParams {
  inspectionUrl: string;
  siteUrl: string;
  languageCode: string;
}

const GSC_TIMEOUT_MS = 30_000;
export const SITES_HINT = 'Call gsc_sites and use a site_url exactly as the list shows it.';

async function call(ctx: GscContext, method: 'GET' | 'POST', url: string, body?: unknown): Promise<unknown> {
  const headers = await ctx.auth.headers(url);
  const { json } = await googleCall(
    {
      api: 'Search Console',
      method,
      url,
      headers,
      ...(body !== undefined ? { body } : {}),
      timeoutMs: GSC_TIMEOUT_MS,
      quotaHint: 'Ask for fewer rows or for a shorter date range.',
      permissionHints: [
        SITES_HINT,
        'If Google names an API that is off or a scope that is absent, tell the user. The README of seo-probe-mcp has the setup steps.',
      ],
      clientHints: [SITES_HINT, 'Read the message of Google and correct the other parameters.'],
    },
    ctx.fetch,
  );
  return json;
}

const sitePath = (ctx: GscContext, siteUrl: string): string =>
  `${ctx.config.endpoints.webmasters}/sites/${encodeURIComponent(siteUrl)}`;

export function listSites(ctx: GscContext): Promise<unknown> {
  return call(ctx, 'GET', `${ctx.config.endpoints.webmasters}/sites`);
}

export function querySearchAnalytics(
  ctx: GscContext,
  siteUrl: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  return call(ctx, 'POST', `${sitePath(ctx, siteUrl)}/searchAnalytics/query`, body);
}

export function inspectUrl(ctx: GscContext, params: InspectParams): Promise<unknown> {
  return call(ctx, 'POST', `${ctx.config.endpoints.inspection}/urlInspection/index:inspect`, params);
}

export function listSitemaps(ctx: GscContext, siteUrl: string): Promise<unknown> {
  return call(ctx, 'GET', `${sitePath(ctx, siteUrl)}/sitemaps`);
}
