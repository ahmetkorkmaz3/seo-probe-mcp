import type { Config } from '../config.js';
import { type CruxParams, queryCrux } from './crux.js';
import { type GoogleContext, type PagespeedParams, runPagespeed } from './psi.js';

/** The calls to Google that the tools use. A test can replace the full object. */
export interface GoogleApi {
  runPagespeed(params: PagespeedParams): Promise<unknown>;
  /** Gives null when the Chrome UX Report has no data for the key. */
  queryCrux(params: CruxParams): Promise<unknown | null>;
}

export interface GoogleApiDeps {
  fetch?: typeof fetch;
}

export function createGoogleApi(config: Config, deps: GoogleApiDeps = {}): GoogleApi {
  const ctx: GoogleContext = { config, fetch: deps.fetch ?? fetch };
  return {
    runPagespeed: (params) => runPagespeed(ctx, params),
    queryCrux: (params) => queryCrux(ctx, params),
  };
}
