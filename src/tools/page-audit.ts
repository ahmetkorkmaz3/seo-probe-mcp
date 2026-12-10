import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { type Issue, pageIssues, reasonIssues } from '../seo/issues.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import {
  createRobotsCache,
  IssueSchema,
  inspectPage,
  READ_ONLY,
  REASONS_TEXT,
  RedirectSchema,
  UrlInput,
  UserAgentInput,
} from './shared.js';

export const PageAuditInput = z.object({
  url: UrlInput.describe('The absolute http or https URL of the page.'),
  user_agent: UserAgentInput,
});

const MAX_HREFLANG_SHOWN = 100;

const PageSchema = z.object({
  title: z.string().nullable(),
  title_length: z.number().int(),
  title_count: z.number().int(),
  meta_description: z.string().nullable(),
  meta_description_length: z.number().int(),
  canonical: z.string().nullable().describe('The first canonical link, as an absolute URL.'),
  canonical_count: z.number().int(),
  robots_meta: z.string().nullable().describe('All robots and googlebot meta tags, joined, in lower case.'),
  lang: z.string().nullable(),
  viewport: z.string().nullable(),
  hreflang: z
    .array(z.object({ lang: z.string(), href: z.string() }))
    .describe(`The first ${MAX_HREFLANG_SHOWN} hreflang links.`),
  hreflang_count: z.number().int().describe('The number of all hreflang links of the page.'),
  h1: z.array(z.string()),
  h2_count: z.number().int(),
  open_graph: z.record(z.string(), z.string()),
  twitter: z.record(z.string(), z.string()),
  structured_data: z
    .array(z.object({ types: z.array(z.string()), valid_json: z.boolean(), error: z.string().optional() }))
    .describe('One entry for each JSON-LD block. Types are from the top level and from @graph.'),
  images: z.object({
    total: z.number().int(),
    missing_alt: z.number().int(),
    missing_alt_samples: z.array(z.string()),
  }),
  links: z.object({ internal: z.number().int(), external: z.number().int(), nofollow: z.number().int() }),
  word_count: z.number().int(),
});

export const PageAuditOutput = z.object({
  url: z.string(),
  final_url: z.string(),
  status: z.number().int().describe('The status of the final response.'),
  redirects: z.array(RedirectSchema),
  content_type: z.string().nullable(),
  is_html: z.boolean(),
  indexable: z.boolean(),
  indexability_reasons: z.array(z.string()).describe(REASONS_TEXT),
  robots_txt_allowed: z
    .boolean()
    .nullable()
    .describe(
      'The robots.txt answer for Googlebot. false also when robots.txt gave a 5xx status or 429. null when a network error stopped the robots.txt request.',
    ),
  x_robots_tag: z.string().nullable(),
  page: PageSchema.nullable().describe('null when the final response is not a 200 HTML page.'),
  issues: z.array(IssueSchema),
  body_truncated: z.boolean(),
});

export const PAGE_AUDIT_DESCRIPTION = [
  'Fetches one page and reports its on-page SEO signals: status, redirect chain, title, meta description, canonical, robots directives, hreflang, headings, Open Graph tags, JSON-LD types, image alt text, link counts.',
  'It also says if the page is indexable and lists the issues it found.',
  'The tool reads the HTML that the server sends. It does not run JavaScript, so it does not see content that a script adds.',
  'The JSON-LD check parses the blocks and lists the types. It gives no rich result verdict.',
].join(' ');

export function registerPageAudit(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'page_audit',
    {
      title: 'Audit the SEO signals of one page',
      description: PAGE_AUDIT_DESCRIPTION,
      inputSchema: PageAuditInput,
      outputSchema: PageAuditOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const robots = createRobotsCache(deps.http, args.user_agent);
        const inspection = await inspectPage(deps.http, robots, args.url, { userAgent: args.user_agent });
        const { page, signals, indexability } = inspection;

        let issues: Issue[];
        if (signals) {
          issues = pageIssues(signals, { indexability, finalUrl: page.finalUrl, truncated: page.truncated });
        } else if (page.status !== 200) {
          issues = reasonIssues(indexability.reasons.filter((reason) => reason.startsWith('status_')));
        } else {
          issues = [
            {
              code: 'not_html',
              severity: 'info',
              message: `The response has the content type "${page.contentType ?? 'unknown'}". The tool did not parse it.`,
            },
            ...reasonIssues(indexability.reasons),
          ];
        }

        const result = {
          url: page.url,
          final_url: page.finalUrl,
          status: page.status,
          redirects: page.redirects,
          content_type: page.contentType,
          is_html: inspection.isHtml,
          indexable: indexability.indexable,
          indexability_reasons: indexability.reasons,
          robots_txt_allowed: inspection.robotsAllowed,
          x_robots_tag: inspection.xRobotsTag,
          page: signals
            ? {
                ...signals,
                hreflang: signals.hreflang.slice(0, MAX_HREFLANG_SHOWN),
                title_length: signals.title?.length ?? 0,
                meta_description_length: signals.meta_description?.length ?? 0,
              }
            : null,
          issues,
          body_truncated: page.truncated,
        };
        const verdict = indexability.indexable
          ? 'indexable'
          : `not indexable (${indexability.reasons.join(', ')})`;
        return jsonResult(result, `Status ${page.status}, ${verdict}, ${issues.length} issue(s).`);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
