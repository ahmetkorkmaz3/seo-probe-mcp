import type { Config } from '../config.js';
import { type AuthProvider, createAuth } from './auth.js';
import { type CruxParams, queryCrux } from './crux.js';
import {
  type GscContext,
  type InspectParams,
  inspectUrl,
  listSitemaps,
  listSites,
  querySearchAnalytics,
} from './gsc.js';
import { type PagespeedParams, runPagespeed } from './psi.js';

/** The calls to Google that the tools use. A test can replace the full object. */
export interface GoogleApi {
  runPagespeed(params: PagespeedParams): Promise<unknown>;
  /** Gives null when the Chrome UX Report has no data for the key. */
  queryCrux(params: CruxParams): Promise<unknown | null>;
  listSites(): Promise<unknown>;
  querySearchAnalytics(siteUrl: string, body: Record<string, unknown>): Promise<unknown>;
  inspectUrl(params: InspectParams): Promise<unknown>;
  listSitemaps(siteUrl: string): Promise<unknown>;
}

export interface GoogleApiDeps {
  fetch?: typeof fetch;
  /** Credentials for Search Console. The default is Application Default Credentials. */
  auth?: AuthProvider;
}

export function createGoogleApi(config: Config, deps: GoogleApiDeps = {}): GoogleApi {
  const ctx: GscContext = { config, fetch: deps.fetch ?? fetch, auth: deps.auth ?? createAuth() };
  return {
    runPagespeed: (params) => runPagespeed(ctx, params),
    queryCrux: (params) => queryCrux(ctx, params),
    listSites: () => listSites(ctx),
    querySearchAnalytics: (siteUrl, body) => querySearchAnalytics(ctx, siteUrl, body),
    inspectUrl: (params) => inspectUrl(ctx, params),
    listSitemaps: (siteUrl) => listSitemaps(ctx, siteUrl),
  };
}
