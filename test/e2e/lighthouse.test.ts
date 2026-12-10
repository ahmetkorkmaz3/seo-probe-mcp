import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { connect, type TestClient } from '../helpers/client.js';
import { type Site, startSite } from '../helpers/site.js';

// This test starts a real Chrome. Run it with `npm run test:e2e`.
const html = readFileSync(path.resolve(import.meta.dirname, '../fixtures/html/complete.html'), 'utf8');

let site: Site;
let mcp: TestClient;

beforeAll(async () => {
  site = await startSite({
    '/urun/kirmizi-hali': { body: html },
    '/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
  });
  // The real configuration, so that CHROME_PATH and SEO_PROBE_CHROME_FLAGS apply (CI sets --no-sandbox).
  mcp = await connect(loadConfig(process.env));
});

afterAll(async () => {
  await mcp?.close();
  await site?.close();
});

describe('lighthouse tool with a real Chrome', () => {
  it('gives scores and lab metrics for a local page', async () => {
    const result = await mcp.call('lighthouse', { url: site.url('/urun/kirmizi-hali') });
    expect(result.text).not.toContain('"error"');
    expect(result.isError).toBe(false);
    const data = result.data as {
      lighthouse_version: string;
      form_factor: string;
      scores: { performance: number | null; seo: number | null; accessibility: number | null };
      lab: { lcp_ms: number | null; fcp_ms: number | null };
      runtime_error: string | null;
    };
    expect(data.lighthouse_version).toMatch(/^\d+\.\d+\.\d+/);
    expect(data.form_factor).toBe('mobile');
    expect(data.runtime_error).toBeNull();
    expect(data.scores.performance).toBeGreaterThanOrEqual(0);
    expect(data.scores.performance).toBeLessThanOrEqual(100);
    expect(data.scores.seo).toBeGreaterThanOrEqual(50);
    expect(data.scores.accessibility).toBeNull();
    expect(data.lab.fcp_ms).toBeGreaterThan(0);
    expect(site.requests.some((request) => request.path === '/urun/kirmizi-hali')).toBe(true);
  });

  it('runs the desktop configuration', async () => {
    const result = await mcp.call('lighthouse', {
      url: site.url('/urun/kirmizi-hali'),
      strategy: 'desktop',
      categories: ['seo'],
    });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ form_factor: 'desktop', strategy: 'desktop' });
    expect((result.data.scores as { performance: number | null }).performance).toBeNull();
  });
});
