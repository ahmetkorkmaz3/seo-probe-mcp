import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { isRecord } from '../google/http.js';
import type { ServerDeps } from '../server.js';
import { normalizeSiteUrl, SiteUrlInput, strings, text } from './gsc-shared.js';
import { jsonResult } from './result.js';
import { originOf, READ_ONLY, UrlInput } from './shared.js';

const MAX_LIST = 10;
const MAX_ISSUES = 20;

export const GscInspectInput = z.object({
  site_url: SiteUrlInput,
  url: UrlInput.describe('The absolute URL of the page. It must be in the property.'),
  language_code: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
    .default('en-US')
    .describe('The language of the messages from Google, for example "tr-TR".'),
});

export const GscInspectOutput = z.object({
  site_url: z.string(),
  url: z.string(),
  inspection_link: z.string().nullable().describe('The link to this inspection in Search Console.'),
  verdict: z.string().nullable().describe('PASS, PARTIAL, FAIL or NEUTRAL.'),
  coverage_state: z.string().nullable().describe('For example "Submitted and indexed".'),
  robots_txt_state: z.string().nullable(),
  indexing_state: z.string().nullable(),
  page_fetch_state: z.string().nullable(),
  last_crawl_time: z.string().nullable(),
  crawled_as: z.string().nullable(),
  google_canonical: z.string().nullable().describe('The canonical URL that Google selected.'),
  user_canonical: z.string().nullable().describe('The canonical URL that the page declares.'),
  canonical_match: z.boolean().nullable().describe('null when one of the two canonical URLs is unknown.'),
  sitemaps: z.array(z.string()),
  referring_urls: z.array(z.string()),
  rich_results: z
    .object({
      verdict: z.string().nullable(),
      detected_types: z.array(z.string()),
      issues: z.array(z.object({ type: z.string(), severity: z.string().nullable(), message: z.string() })),
    })
    .nullable(),
});

export const GSC_INSPECT_DESCRIPTION = [
  'Gives the index state of one URL as Google has it: verdict, coverage state, last crawl, the canonical URL that Google selected, and rich result issues.',
  'The data is from the Google index. It is not a live test of the page. Use page_audit for the page as it is now.',
  'Google permits about 2000 inspections for each property in one day.',
].join(' ');

export function registerGscInspect(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'gsc_inspect',
    {
      title: 'Inspect a URL in the Google index',
      description: GSC_INSPECT_DESCRIPTION,
      inputSchema: GscInspectInput,
      outputSchema: GscInspectOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const siteUrl = normalizeSiteUrl(args.site_url);
        const url = args.url.trim();
        originOf(url);
        const raw = await deps.google.inspectUrl({
          inspectionUrl: url,
          siteUrl,
          languageCode: args.language_code,
        });
        const inspection = isRecord(raw) && isRecord(raw.inspectionResult) ? raw.inspectionResult : {};
        const index = isRecord(inspection.indexStatusResult) ? inspection.indexStatusResult : {};
        const googleCanonical = text(index.googleCanonical);
        const userCanonical = text(index.userCanonical);

        let richResults: z.infer<typeof GscInspectOutput>['rich_results'] = null;
        if (isRecord(inspection.richResultsResult)) {
          const rich = inspection.richResultsResult;
          const types: string[] = [];
          const issues: Array<{ type: string; severity: string | null; message: string }> = [];
          for (const detected of Array.isArray(rich.detectedItems) ? rich.detectedItems : []) {
            const type = isRecord(detected) ? text(detected.richResultType) : null;
            if (!isRecord(detected) || type === null) continue;
            types.push(type);
            for (const item of Array.isArray(detected.items) ? detected.items : []) {
              for (const issue of isRecord(item) && Array.isArray(item.issues) ? item.issues : []) {
                const message = isRecord(issue) ? text(issue.issueMessage) : null;
                if (!isRecord(issue) || message === null) continue;
                issues.push({ type, severity: text(issue.severity), message: message.slice(0, 300) });
              }
            }
          }
          richResults = {
            verdict: text(rich.verdict),
            detected_types: types.slice(0, MAX_ISSUES),
            issues: issues.slice(0, MAX_ISSUES),
          };
        }

        const result = {
          site_url: siteUrl,
          url,
          inspection_link: text(inspection.inspectionResultLink),
          verdict: text(index.verdict),
          coverage_state: text(index.coverageState),
          robots_txt_state: text(index.robotsTxtState),
          indexing_state: text(index.indexingState),
          page_fetch_state: text(index.pageFetchState),
          last_crawl_time: text(index.lastCrawlTime),
          crawled_as: text(index.crawledAs),
          google_canonical: googleCanonical,
          user_canonical: userCanonical,
          canonical_match:
            googleCanonical === null || userCanonical === null ? null : googleCanonical === userCanonical,
          sitemaps: strings(index.sitemap, MAX_LIST),
          referring_urls: strings(index.referringUrls, MAX_LIST),
          rich_results: richResults,
        };
        return jsonResult(
          result,
          `${result.verdict ?? 'No verdict'}: ${result.coverage_state ?? 'no coverage state'}.`,
        );
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
