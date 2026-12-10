// Starts the built server over stdio and calls each tool that needs no credentials against a real site.
// Usage: npx tsx scripts/live-check.ts [url]     Example: npx tsx scripts/live-check.ts https://example.com/
// Add the word "slow" to also run pagespeed and lighthouse (they take up to one minute each).
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const url = process.argv[2] ?? 'https://example.com/';
const slow = process.argv.includes('slow');
const transport = new StdioClientTransport({ command: 'node', args: ['dist/index.js'], stderr: 'pipe' });
const client = new Client({ name: 'live-check', version: '0.0.0' });
await client.connect(transport);

type Data = Record<string, unknown>;
let failures = 0;

async function call(
  name: string,
  args: Data,
  pick: (data: Data) => unknown,
  timeout = 60_000,
): Promise<Data> {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args }, { timeout });
  const data = (result.structuredContent ?? {}) as Data;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.isError) {
    failures += 1;
    const error = data.error as { code: string; message: string } | undefined;
    process.stdout.write(`FAIL ${name} (${seconds} s): ${error?.code} ${error?.message}\n`);
  } else {
    process.stdout.write(`ok   ${name} (${seconds} s): ${JSON.stringify(pick(data))}\n`);
  }
  return data;
}

const codes = (data: Data): string[] =>
  ((data.issues ?? []) as Array<{ code: string }>).map((issue) => issue.code);

await call('page_audit', { url }, (data) => ({
  status: data.status,
  indexable: data.indexable,
  title: (data.page as { title?: string } | null)?.title,
  issues: codes(data),
}));
await call(
  'robots',
  { url, test_paths: ['/', '/search?q=test'], test_user_agents: ['Googlebot', 'GPTBot'] },
  (data) => ({
    status: data.status,
    groups: data.group_count,
    sitemaps: (data.sitemaps as string[]).length,
    tests: (data.tests as Array<{ user_agent: string; path: string; allowed: boolean }>).map(
      (test) => `${test.user_agent} ${test.path} ${test.allowed ? 'allowed' : 'blocked'}`,
    ),
  }),
);
const sitemap = await call(
  'sitemap',
  { url: new URL('/', url).href, max_sitemaps: 5, sample: 5, check_sample: true },
  (data) => ({
    source: data.source,
    files: (data.files as Array<{ kind: string }>).map((file) => file.kind),
    total_urls: data.total_urls,
    lastmod_max: data.lastmod_max,
    checks: (data.checks as Array<{ status: number | null; indexable: boolean | null }> | null)?.map(
      (check) => `${check.status}${check.indexable ? '' : ' not indexable'}`,
    ),
    issues: codes(data),
  }),
  120_000,
);
const sample = (sitemap.sample ?? []) as string[];
await call(
  'check_urls',
  { urls: [url, ...sample.slice(0, 3), new URL('/this-page-does-not-exist-404', url).href] },
  (data) => data.summary,
);

if (slow) {
  await call(
    'pagespeed',
    { url },
    (data) => ({ scores: data.scores, lab: data.lab, field_scope: data.field_scope, field: data.field }),
    120_000,
  );
  await call(
    'lighthouse',
    { url, categories: ['seo', 'performance'] },
    (data) => ({ scores: data.scores, lab: data.lab, failed: data.failed_audit_count }),
    150_000,
  );
}

await client.close();
process.exit(failures > 0 ? 1 : 0);
