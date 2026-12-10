import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('gives the defaults for an empty environment', () => {
    const config = loadConfig({});
    expect(config.googleApiKey).toBeUndefined();
    expect(config.allowPrivate).toBe(false);
    expect(config.chromePath).toBeUndefined();
    expect(config.chromeFlags).toEqual([]);
    expect(config.fetchTimeoutMs).toBe(15_000);
    expect(config.maxBodyBytes).toBe(5_000_000);
    expect(config.endpoints).toEqual({
      psi: 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
      crux: 'https://chromeuxreport.googleapis.com/v1',
      webmasters: 'https://www.googleapis.com/webmasters/v3',
      inspection: 'https://searchconsole.googleapis.com/v1',
    });
  });

  it('opens private addresses only for the values 1 and true', () => {
    expect(loadConfig({ SEO_PROBE_ALLOW_PRIVATE: '1' }).allowPrivate).toBe(true);
    expect(loadConfig({ SEO_PROBE_ALLOW_PRIVATE: 'true' }).allowPrivate).toBe(true);
    expect(loadConfig({ SEO_PROBE_ALLOW_PRIVATE: '0' }).allowPrivate).toBe(false);
    expect(loadConfig({ SEO_PROBE_ALLOW_PRIVATE: 'yes' }).allowPrivate).toBe(false);
  });

  it('trims the API key and reads an empty key as absent', () => {
    expect(loadConfig({ GOOGLE_API_KEY: '  abc123 ' }).googleApiKey).toBe('abc123');
    expect(loadConfig({ GOOGLE_API_KEY: '   ' }).googleApiKey).toBeUndefined();
  });

  it('prefers SEO_PROBE_GOOGLE_API_KEY to GOOGLE_API_KEY', () => {
    const config = loadConfig({ GOOGLE_API_KEY: 'general', SEO_PROBE_GOOGLE_API_KEY: 'specific' });
    expect(config.googleApiKey).toBe('specific');
  });

  it('splits the Chrome flags on spaces', () => {
    const config = loadConfig({
      SEO_PROBE_CHROME_FLAGS: '--no-sandbox  --disable-gpu',
      CHROME_PATH: '/x/chrome',
    });
    expect(config.chromeFlags).toEqual(['--no-sandbox', '--disable-gpu']);
    expect(config.chromePath).toBe('/x/chrome');
  });

  it('reads the timeout and the size cap', () => {
    const config = loadConfig({ SEO_PROBE_FETCH_TIMEOUT_MS: '3000', SEO_PROBE_MAX_BODY_BYTES: '1000' });
    expect(config.fetchTimeoutMs).toBe(3000);
    expect(config.maxBodyBytes).toBe(1000);
  });

  it('names the variable when a number is not valid', () => {
    expect(() => loadConfig({ SEO_PROBE_FETCH_TIMEOUT_MS: 'fast' })).toThrow(/SEO_PROBE_FETCH_TIMEOUT_MS/);
    expect(() => loadConfig({ SEO_PROBE_MAX_BODY_BYTES: '-5' })).toThrow(/SEO_PROBE_MAX_BODY_BYTES/);
  });
});
