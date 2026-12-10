import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import {
  CHECK_MAX_BYTES,
  createRobotsCache,
  inspectPage,
  mapLimit,
  READ_ONLY,
  REASONS_TEXT,
  RedirectSchema,
  rowError,
  UserAgentInput,
} from './shared.js';

const MAX_URLS = 50;
const CONCURRENCY = 5;

export const CheckUrlsInput = z.object({
  urls: z
    .array(z.string().min(1).max(2048))
    .min(1)
    .max(MAX_URLS)
    .describe(`1 to ${MAX_URLS} absolute http or https URLs.`),
  user_agent: UserAgentInput,
});

const Row = z.object({
  url: z.string(),
  status: z
    .number()
    .int()
    .nullable()
    .describe('The status of the final response. null when the request failed.'),
  final_url: z.string().nullable(),
  redirect_count: z.number().int(),
  redirects: z.array(RedirectSchema),
  indexable: z.boolean().nullable(),
  reasons: z.array(z.string()).describe(REASONS_TEXT),
  canonical: z.string().nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const CheckUrlsOutput = z.object({
  results: z.array(Row).describe('One row for each URL, in the order of the input.'),
  summary: z.object({
    total: z.number().int(),
    status_2xx: z.number().int(),
    status_3xx: z.number().int(),
    status_4xx: z.number().int(),
    status_5xx: z.number().int(),
    failed: z.number().int().describe('Requests with no response: bad URL, refused host, timeout.'),
    redirected: z.number().int().describe('URLs with one redirect hop or more.'),
    not_indexable: z.number().int(),
  }),
});

export const CHECK_URLS_DESCRIPTION = [
  'Examines a list of URLs: final status, redirect chain, canonical, and indexability.',
  'Use it after a migration or a redirect change, or to examine the URLs of a sitemap.',
  'A URL that fails gives a row with an error. The other rows still have results.',
  'The status counts in the summary use the final response, after redirects.',
].join(' ');

export function registerCheckUrls(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'check_urls',
    {
      title: 'Check status, redirects and indexability of URLs',
      description: CHECK_URLS_DESCRIPTION,
      inputSchema: CheckUrlsInput,
      outputSchema: CheckUrlsOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const robots = createRobotsCache(deps.http, args.user_agent);
        const results = await mapLimit(args.urls, CONCURRENCY, async (url) => {
          try {
            const { page, signals, indexability } = await inspectPage(deps.http, robots, url, {
              userAgent: args.user_agent,
              maxBytes: CHECK_MAX_BYTES,
            });
            return {
              url,
              status: page.status,
              final_url: page.finalUrl,
              redirect_count: page.redirects.length,
              redirects: page.redirects,
              indexable: indexability.indexable,
              reasons: indexability.reasons,
              canonical: signals?.canonical ?? null,
              error: null,
            };
          } catch (err) {
            return {
              url,
              status: null,
              final_url: null,
              redirect_count: 0,
              redirects: [],
              indexable: null,
              reasons: [],
              canonical: null,
              error: rowError(err),
            };
          }
        });

        const inRange = (low: number) =>
          results.filter((row) => row.status !== null && row.status >= low && row.status < low + 100).length;
        const summary = {
          total: results.length,
          status_2xx: inRange(200),
          status_3xx: inRange(300),
          status_4xx: inRange(400),
          status_5xx: inRange(500),
          failed: results.filter((row) => row.status === null).length,
          redirected: results.filter((row) => row.redirect_count > 0).length,
          not_indexable: results.filter((row) => row.indexable === false).length,
        };
        const line = `${summary.total} URL(s): ${summary.status_2xx} with 2xx, ${summary.status_4xx} with 4xx, ${summary.status_5xx} with 5xx, ${summary.failed} failed, ${summary.redirected} redirected, ${summary.not_indexable} not indexable.`;
        return jsonResult({ results, summary }, line);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
