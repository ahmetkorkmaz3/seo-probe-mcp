import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolError } from '../../src/errors/tool-error.js';
import {
  createLighthouseRunner,
  type LighthouseOptions,
  type LighthouseRunner,
} from '../../src/lighthouse/run.js';
import { connect, type TestClient, testConfig } from '../helpers/client.js';

const lhr = (
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../fixtures/google/psi.json'), 'utf8')) as {
    lighthouseResult: Record<string, unknown>;
  }
).lighthouseResult;

interface Call {
  url: string;
  opts: LighthouseOptions;
}

let mcp: TestClient;
let calls: Call[];

async function start(run: (call: Call) => Promise<unknown>): Promise<void> {
  calls = [];
  const lighthouse: LighthouseRunner = {
    run: (url, opts) => {
      calls.push({ url, opts });
      return run({ url, opts });
    },
  };
  mcp = await connect(testConfig(), { lighthouse });
}

afterEach(async () => {
  await mcp?.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('lighthouse tool', () => {
  it('gives the summary of a run', async () => {
    await start(async () => lhr);
    const result = await mcp.call('lighthouse', { url: 'http://127.0.0.1:3000/urun' });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({
      url: 'http://127.0.0.1:3000/urun',
      strategy: 'mobile',
      lighthouse_version: '13.0.1',
      scores: { performance: 46, accessibility: null, best_practices: null, seo: 92 },
      lab: { lcp_ms: 6234, cls: 0.083, tbt_ms: 488, fcp_ms: 2815, si_ms: 5121 },
      failed_audit_count: 3,
      runtime_error: null,
    });
    expect(calls).toEqual([
      {
        url: 'http://127.0.0.1:3000/urun',
        opts: { strategy: 'mobile', categories: ['performance', 'seo'], locale: undefined },
      },
    ]);
  });

  it('passes the strategy, the categories, the locale and max_audits', async () => {
    await start(async () => lhr);
    const result = await mcp.call('lighthouse', {
      url: 'http://127.0.0.1:3000/',
      strategy: 'desktop',
      categories: ['seo'],
      locale: 'tr',
      max_audits: 1,
    });
    expect(calls[0]?.opts).toEqual({ strategy: 'desktop', categories: ['seo'], locale: 'tr' });
    expect(result.data.failed_audits).toHaveLength(1);
    expect(result.data.strategy).toBe('desktop');
  });

  it('refuses a private address before a run', async () => {
    await start(async () => lhr);
    const result = await mcp.call('lighthouse', { url: 'http://10.0.0.5/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'HOST_NOT_ALLOWED' } });
    expect(calls).toHaveLength(0);
  });

  it('refuses a URL that is not http or https', async () => {
    await start(async () => lhr);
    const result = await mcp.call('lighthouse', { url: 'file:///etc/passwd' });
    expect(result.data).toMatchObject({ error: { code: 'INVALID_URL' } });
    expect(calls).toHaveLength(0);
  });

  it('returns LIGHTHOUSE_FAILED when the run has a runtime error and no scores', async () => {
    await start(async () => ({
      lighthouseVersion: '13.8.0',
      runtimeError: { code: 'FAILED_DOCUMENT_REQUEST', message: 'Lighthouse was unable to load the page.' },
      categories: { performance: { score: null }, seo: { score: null } },
      audits: {},
    }));
    const result = await mcp.call('lighthouse', { url: 'http://127.0.0.1:9/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'LIGHTHOUSE_FAILED' } });
    expect(result.text).toContain('FAILED_DOCUMENT_REQUEST');
  });

  it('keeps a runtime error as text when the run has scores', async () => {
    await start(async () => ({
      ...lhr,
      runtimeError: { code: 'ERRORED_DOCUMENT_REQUEST', message: 'Status code: 404' },
    }));
    const result = await mcp.call('lighthouse', { url: 'http://127.0.0.1:3000/yok' });
    expect(result.isError).toBe(false);
    expect(result.data.runtime_error).toBe('ERRORED_DOCUMENT_REQUEST: Status code: 404');
  });

  it('returns the error of the runner', async () => {
    await start(async () => {
      throw new ToolError({
        code: 'CHROME_NOT_FOUND',
        message: 'The server found no Chrome.',
        likelyCause: 'Chrome is not installed.',
        nextActions: ['Install Chrome.'],
      });
    });
    const result = await mcp.call('lighthouse', { url: 'http://127.0.0.1:3000/' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ error: { code: 'CHROME_NOT_FOUND' } });
  });
});

describe('createLighthouseRunner', () => {
  const opts: LighthouseOptions = { strategy: 'mobile', categories: ['seo'], locale: undefined };

  it('does one run at a time, in the order of the calls', async () => {
    const events: string[] = [];
    const runner = createLighthouseRunner(testConfig(), {
      execute: async (url) => {
        events.push(`start ${url}`);
        await sleep(url === 'a' ? 30 : 5);
        events.push(`end ${url}`);
        return { url };
      },
    });
    const results = await Promise.all([runner.run('a', opts), runner.run('b', opts), runner.run('c', opts)]);
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(results).toEqual([{ url: 'a' }, { url: 'b' }, { url: 'c' }]);
  });

  it('does the next run after a run that failed', async () => {
    const runner = createLighthouseRunner(testConfig(), {
      execute: async (url) => {
        if (url === 'bad') throw new Error('boom');
        return 'ok';
      },
    });
    const bad = runner.run('bad', opts);
    const good = runner.run('good', opts);
    await expect(bad).rejects.toMatchObject({
      code: 'LIGHTHOUSE_FAILED',
      message: expect.stringContaining('boom'),
    });
    await expect(good).resolves.toBe('ok');
  });

  it('refuses a call when too many runs wait', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = createLighthouseRunner(testConfig(), { execute: () => gate.then(() => 'ok') });
    const accepted = Array.from({ length: 6 }, () => runner.run('x', opts));
    await expect(runner.run('x', opts)).rejects.toMatchObject({ code: 'LIGHTHOUSE_FAILED', retryable: true });
    release();
    await expect(Promise.all(accepted)).resolves.toHaveLength(6);
  });

  it('returns CHROME_NOT_FOUND for a Chrome path that does not exist', async () => {
    const runner = createLighthouseRunner(testConfig({ chromePath: '/nonexistent/seo-probe-chrome' }));
    await expect(runner.run('http://127.0.0.1:9/', opts)).rejects.toMatchObject({
      code: 'CHROME_NOT_FOUND',
      message: expect.stringContaining('/nonexistent/seo-probe-chrome'),
    });
  });
});
