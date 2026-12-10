export interface Endpoints {
  psi: string;
  crux: string;
  webmasters: string;
  inspection: string;
}

export interface Config {
  /** Key for PageSpeed Insights and the Chrome UX Report. */
  googleApiKey: string | undefined;
  /**
   * When false, a tool refuses private network addresses. A loopback address stays open for a call that
   * starts with a loopback URL.
   */
  allowPrivate: boolean;
  chromePath: string | undefined;
  chromeFlags: string[];
  fetchTimeoutMs: number;
  maxBodyBytes: number;
  /** Fixed in production. A test points them at a local stub. */
  endpoints: Endpoints;
}

export const DEFAULT_ENDPOINTS: Endpoints = {
  psi: 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
  crux: 'https://chromeuxreport.googleapis.com/v1',
  webmasters: 'https://www.googleapis.com/webmasters/v3',
  inspection: 'https://searchconsole.googleapis.com/v1',
};

function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = text(env[name]);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer. The value "${raw}" is not valid.`);
  }
  return value;
}

/** Reads the configuration from environment variables. Throws when a value is not valid. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const allow = text(env.SEO_PROBE_ALLOW_PRIVATE);
  return {
    googleApiKey: text(env.SEO_PROBE_GOOGLE_API_KEY) ?? text(env.GOOGLE_API_KEY),
    allowPrivate: allow === '1' || allow === 'true',
    chromePath: text(env.CHROME_PATH),
    chromeFlags: text(env.SEO_PROBE_CHROME_FLAGS)?.split(/\s+/) ?? [],
    fetchTimeoutMs: positiveInt(env, 'SEO_PROBE_FETCH_TIMEOUT_MS', 15_000),
    maxBodyBytes: positiveInt(env, 'SEO_PROBE_MAX_BODY_BYTES', 5_000_000),
    endpoints: { ...DEFAULT_ENDPOINTS },
  };
}
