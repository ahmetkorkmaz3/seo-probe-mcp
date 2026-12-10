import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { decodeBody } from '../seo/html.js';
import { parseRobots, type RobotsFile, testRobots } from '../seo/robots.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import { originOf, READ_ONLY, ROBOTS_MAX_BYTES, UrlInput, UserAgentInput } from './shared.js';

const MAX_GROUPS = 50;
const MAX_RULES = 100;
const MAX_SITEMAPS = 50;

export const RobotsInput = z.object({
  url: UrlInput.describe('A URL on the site. The tool reads /robots.txt of the same scheme, host and port.'),
  test_paths: z
    .array(z.string().min(1).max(2048))
    .max(50)
    .default([])
    .describe('Paths or full URLs to test against the rules, for example "/cart" or "/search?q=rug".'),
  test_user_agents: z
    .array(z.string().min(1).max(200))
    .min(1)
    .max(10)
    .default(['Googlebot'])
    .describe('Crawler names to test, for example "Googlebot", "Bingbot", "GPTBot".'),
  user_agent: UserAgentInput,
});

const RuleSchema = z.object({
  type: z.enum(['allow', 'disallow']),
  path: z.string(),
  line: z.number().int().describe('The line in the file, counted from 1.'),
});

export const RobotsOutput = z.object({
  robots_url: z.string(),
  final_url: z.string(),
  status: z.number().int(),
  found: z.boolean().describe('True when the response has a 2xx status.'),
  note: z.string().nullable().describe('How a crawler reads a file that is missing or that failed.'),
  groups: z.array(
    z.object({
      user_agents: z.array(z.string()),
      rules: z.array(RuleSchema),
      rule_count: z.number().int(),
      crawl_delay: z.number().nullable(),
    }),
  ),
  group_count: z.number().int(),
  sitemaps: z.array(z.string()),
  warnings: z.array(z.string()),
  tests: z.array(
    z.object({
      user_agent: z.string(),
      path: z.string(),
      allowed: z.boolean(),
      rule: RuleSchema.nullable().describe('The rule that decided the answer. null when no rule matched.'),
      group: z.string().nullable().describe('The user agent name of the group that the crawler obeys.'),
    }),
  ),
  truncated: z.boolean().describe('True when the file or the lists were longer than the caps.'),
});

export const ROBOTS_DESCRIPTION = [
  'Reads the robots.txt file of a site: groups, rules, crawl delay, sitemap lines, and warnings about lines that crawlers ignore.',
  'With test_paths, it says for each crawler name if the crawler can fetch each path, and which rule decided.',
  'The match obeys RFC 9309: the most specific group, the longest rule, and allow on a tie.',
  'A missing file (4xx) means no limits. A server error (5xx) means crawlers stay away from the full site.',
].join(' ');

const EMPTY: RobotsFile = { groups: [], sitemaps: [], warnings: [] };

export function registerRobots(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'robots',
    {
      title: 'Read and test robots.txt',
      description: ROBOTS_DESCRIPTION,
      inputSchema: RobotsInput,
      outputSchema: RobotsOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const robotsUrl = `${originOf(args.url)}/robots.txt`;
        const page = await deps.http.get(robotsUrl, {
          userAgent: args.user_agent,
          maxBytes: ROBOTS_MAX_BYTES,
          accept: 'text/plain,*/*;q=0.8',
        });

        const found = page.status >= 200 && page.status < 300;
        let file = EMPTY;
        let note: string | null = null;
        // When the file did not load, one answer applies to each path.
        let fallback: boolean | null = null;
        if (found) {
          file = parseRobots(decodeBody(page.body, page.contentType));
          if (page.contentType?.toLowerCase().includes('html')) {
            note = 'The response is an HTML page, not a robots.txt file. Crawlers find no rules in it.';
          }
        } else if (page.status >= 400 && page.status < 500 && page.status !== 429) {
          fallback = true;
          note = `The server answered ${page.status}. Crawlers read a missing robots.txt file as no limits.`;
        } else {
          fallback = false;
          note = `The server answered ${page.status}. Google reads this as a block of the full site until the file loads again.`;
        }

        const tests = args.test_user_agents.flatMap((agent) =>
          args.test_paths.map((path) =>
            fallback === null
              ? { user_agent: agent, path, ...testRobots(file, agent, path) }
              : { user_agent: agent, path, allowed: fallback, rule: null, group: null },
          ),
        );

        const groups = file.groups.slice(0, MAX_GROUPS).map((group) => ({
          user_agents: group.user_agents,
          rules: group.rules.slice(0, MAX_RULES),
          rule_count: group.rules.length,
          crawl_delay: group.crawl_delay ?? null,
        }));
        const cut =
          page.truncated ||
          file.groups.length > MAX_GROUPS ||
          file.groups.some((group) => group.rules.length > MAX_RULES) ||
          file.sitemaps.length > MAX_SITEMAPS;

        const result = {
          robots_url: robotsUrl,
          final_url: page.finalUrl,
          status: page.status,
          found,
          note,
          groups,
          group_count: file.groups.length,
          sitemaps: file.sitemaps.slice(0, MAX_SITEMAPS),
          warnings: file.warnings,
          tests,
          truncated: cut,
        };
        const blocked = tests.filter((test) => !test.allowed).length;
        const line = `Status ${page.status}, ${file.groups.length} group(s), ${file.sitemaps.length} sitemap line(s), ${tests.length} test(s), ${blocked} blocked.`;
        return jsonResult(result, line);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
