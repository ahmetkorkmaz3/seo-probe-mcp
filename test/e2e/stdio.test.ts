import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Site, startSite } from '../helpers/site.js';

// This test starts the built server (dist/index.js) and a real Chrome. Run it with `npm run test:e2e`.
const root = path.resolve(import.meta.dirname, '../..');
const entry = path.join(root, 'dist/index.js');
const html = readFileSync(path.join(root, 'test/fixtures/html/complete.html'), 'utf8');

let site: Site;
let child: ChildProcessWithoutNullStreams;
let stdout = '';
let stderr = '';

function send(message: Record<string, unknown>): void {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

/** Waits for the response with the given id. */
async function response(id: number, timeoutMs: number): Promise<Record<string, unknown>> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        if (message.id === id) return message;
      } catch {
        // The test for clean output reports this line.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No response for id ${id}. stderr: ${stderr.slice(-500)}`);
}

beforeAll(async () => {
  expect(existsSync(entry), 'dist/index.js is absent. Run `npm run build` first.').toBe(true);
  site = await startSite({ '/urun/kirmizi-hali': { body: html } });
  child = spawn(process.execPath, [entry], { cwd: root, env: process.env });
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  send({
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'stdio-test', version: '0.0.0' },
    },
  });
  await response(1, 10_000);
  send({ method: 'notifications/initialized' });
});

afterAll(async () => {
  child?.kill();
  await site?.close();
});

describe('the server on stdio', () => {
  it('lists the 11 tools', async () => {
    send({ id: 2, method: 'tools/list', params: {} });
    const message = await response(2, 10_000);
    const tools = (message.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(tools.sort()).toEqual(
      [
        'check_urls',
        'crux',
        'gsc_inspect',
        'gsc_query',
        'gsc_sitemaps',
        'gsc_sites',
        'lighthouse',
        'page_audit',
        'pagespeed',
        'robots',
        'sitemap',
      ].sort(),
    );
  });

  it('audits a page and runs Lighthouse, and writes only JSON-RPC lines to stdout', async () => {
    const url = site.url('/urun/kirmizi-hali');
    send({ id: 3, method: 'tools/call', params: { name: 'page_audit', arguments: { url } } });
    send({
      id: 4,
      method: 'tools/call',
      params: { name: 'lighthouse', arguments: { url, categories: ['seo'] } },
    });
    const audit = await response(3, 15_000);
    const lighthouse = await response(4, 110_000);
    expect((audit.result as { structuredContent: { status: number } }).structuredContent.status).toBe(200);
    const run = lighthouse.result as { isError?: boolean; structuredContent: { scores?: { seo: number } } };
    expect(run.isError ?? false).toBe(false);
    expect(run.structuredContent.scores?.seo).toBeGreaterThanOrEqual(50);

    const lines = stdout.split('\n').filter((line) => line.trim() !== '');
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) {
      const message = JSON.parse(line) as { jsonrpc?: string };
      expect(message.jsonrpc).toBe('2.0');
    }
  });
});
