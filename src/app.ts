import type { Config } from './config.js';
import { createGoogleApi } from './google/api.js';
import { createLighthouseRunner } from './lighthouse/run.js';
import { createHttpClient } from './net/fetch.js';
import type { ServerDeps } from './server.js';

/** Makes the real dependencies of the server. Nothing here needs credentials or Chrome at the start. */
export function createDeps(config: Config): ServerDeps {
  return {
    config,
    http: createHttpClient(config),
    google: createGoogleApi(config),
    lighthouse: createLighthouseRunner(config),
  };
}
