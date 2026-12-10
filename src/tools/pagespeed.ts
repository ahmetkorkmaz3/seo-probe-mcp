import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { isRecord } from '../google/http.js';
import { FieldDataSchema, mapLoadingExperience, PSI_CATEGORIES } from '../google/psi.js';
import { LhrSummarySchema, summarizeLhr } from '../lighthouse/summary.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import { assertPublicHost, originOf, READ_ONLY, UrlInput } from './shared.js';

export const PagespeedInput = z.object({
  url: UrlInput.describe('The public URL of the page. A Google server fetches it.'),
  strategy: z.enum(['mobile', 'desktop']).default('mobile'),
  categories: z
    .array(z.enum(PSI_CATEGORIES))
    .min(1)
    .max(4)
    .default(['performance', 'seo'])
    .describe('The Lighthouse categories to run.'),
  locale: z
    .string()
    .regex(/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/)
    .optional()
    .describe('The language of the audit titles, for example "tr" or "en-US".'),
  max_audits: z
    .number()
    .int()
    .min(0)
    .max(50)
    .default(10)
    .describe('The largest number of failed audits in the result.'),
});

export const PagespeedOutput = LhrSummarySchema.extend({
  url: z.string(),
  strategy: z.enum(['mobile', 'desktop']),
  analysis_time: z.string().nullable(),
  field: FieldDataSchema.nullable().describe(
    'p75 values from real Chrome users for the last 28 days. null when Google has no field data.',
  ),
  field_scope: z
    .enum(['url', 'origin'])
    .nullable()
    .describe('"origin" means that the page had no data of its own and "field" has the data of the origin.'),
  origin_field: FieldDataSchema.nullable().describe('Field data for all pages of the origin together.'),
});

export const PAGESPEED_DESCRIPTION = [
  'Runs PageSpeed Insights for a public URL: Lighthouse scores, lab metrics, failed audits, and Core Web Vitals field data from real Chrome users.',
  'Google runs the test on its own servers, so the URL must be public. For localhost or a private host, use the lighthouse tool.',
  'One call takes 10 to 60 seconds. It works with no API key. A key (SEO_PROBE_GOOGLE_API_KEY) gives a larger quota.',
  'Lab metrics come from one run and can change from run to run. Field data is the more stable signal.',
].join(' ');

export function registerPagespeed(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'pagespeed',
    {
      title: 'Run PageSpeed Insights',
      description: PAGESPEED_DESCRIPTION,
      inputSchema: PagespeedInput,
      outputSchema: PagespeedOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const url = args.url.trim();
        originOf(url);
        assertPublicHost(url, 'PageSpeed Insights');
        const raw = await deps.google.runPagespeed({
          url,
          strategy: args.strategy,
          categories: args.categories,
          locale: args.locale,
        });
        const answer = isRecord(raw) ? raw : {};
        const summary = summarizeLhr(answer.lighthouseResult, args.max_audits);
        const loading = isRecord(answer.loadingExperience) ? answer.loadingExperience : {};
        const field = mapLoadingExperience(loading);
        const result = {
          ...summary,
          url,
          strategy: args.strategy,
          analysis_time: typeof answer.analysisUTCTimestamp === 'string' ? answer.analysisUTCTimestamp : null,
          field,
          field_scope:
            field === null ? null : loading.origin_fallback === true ? ('origin' as const) : ('url' as const),
          origin_field: mapLoadingExperience(answer.originLoadingExperience),
        };
        const scores = Object.entries(summary.scores)
          .filter(([, score]) => score !== null)
          .map(([name, score]) => `${name} ${score}`)
          .join(', ');
        const fieldLine =
          field === null ? 'no field data' : `field data: ${field.overall ?? 'no overall rating'}`;
        return jsonResult(result, `${args.strategy}: ${scores || 'no scores'}. ${fieldLine}.`);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
