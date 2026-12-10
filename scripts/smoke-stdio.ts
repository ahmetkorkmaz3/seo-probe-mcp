// Starts the built server over stdio, lists the tools and audits one page.
// Usage: npx tsx scripts/smoke-stdio.ts [url]
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const url = process.argv[2] ?? 'https://example.com/';
const transport = new StdioClientTransport({ command: 'node', args: ['dist/index.js'], stderr: 'pipe' });
const client = new Client({ name: 'smoke', version: '0.0.0' });
await client.connect(transport);
const { tools } = await client.listTools();
const result = await client.callTool({ name: 'page_audit', arguments: { url } });
const data = result.structuredContent as {
  status?: number;
  indexable?: boolean;
  page?: { title: string | null } | null;
  error?: { code: string; message: string };
};
process.stdout.write(`tools (${tools.length}): ${tools.map((tool) => tool.name).join(', ')}\n`);
process.stdout.write(
  data.error
    ? `page_audit ${url}: ${data.error.code} ${data.error.message}\n`
    : `page_audit ${url}: status ${data.status}, indexable ${data.indexable}, title ${JSON.stringify(data.page?.title ?? null)}\n`,
);
await client.close();
process.exit(result.isError ? 1 : 0);
