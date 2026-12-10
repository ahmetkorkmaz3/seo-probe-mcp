import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import {
  CruxHistoryRowSchema,
  CruxKeySchema,
  CruxMetricsSchema,
  CruxPeriodSchema,
  mapCruxHistory,
  mapCruxRecord,
} from '../google/crux.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import { originOf, READ_ONLY, UrlInput } from './shared.js';

export const CruxInput = z.object({
  url: UrlInput.describe('The URL of the page. For the scope "origin", any URL of the site.'),
  scope: z
    .enum(['page', 'origin'])
    .default('page')
    .describe(
      '"page" asks for the data of this URL. When the page has no data, the tool gives the data of the origin. "origin" asks for all pages of the origin together.',
    ),
  form_factor: z
    .enum(['all', 'phone', 'desktop', 'tablet'])
    .default('all')
    .describe('The device type. "all" gives all device types together.'),
  history: z
    .boolean()
    .default(false)
    .describe('When true, the result also has the weekly p75 values of about the last 6 months.'),
});

export const CruxOutput = z.object({
  found: z.boolean().describe('False when the Chrome UX Report has no data. This is a normal result.'),
  scope: z.enum(['page', 'origin']).describe('The scope of the data in the result.'),
  origin_fallback: z.boolean().describe('True when the page had no data and the result is for the origin.'),
  key: CruxKeySchema,
  collection_period: CruxPeriodSchema.nullable().describe('The 28 days that the data covers.'),
  metrics: CruxMetricsSchema.nullable(),
  core_web_vitals_pass: z
    .boolean()
    .nullable()
    .describe('True when the p75 values of LCP, INP and CLS are all good. null when LCP or CLS has no data.'),
  history: z
    .array(CruxHistoryRowSchema)
    .nullable()
    .describe('The oldest period first. null when history is false.'),
  note: z.string().nullable(),
});

export const CRUX_DESCRIPTION = [
  'Gives the Core Web Vitals of real Chrome users from the Chrome UX Report: the p75 value, the rating, and the share of good, medium and poor page loads for LCP, INP, CLS, FCP and TTFB.',
  'The data covers the last 28 days. This is the data that Google uses for the page experience signals.',
  'A page or a site with few visits has no data. Then the result has found: false.',
  'The tool needs a Google API key in SEO_PROBE_GOOGLE_API_KEY.',
].join(' ');

const NO_DATA =
  'The Chrome UX Report has no data for this key. A page or a site needs enough visits from Chrome users before Google publishes data.';

export function registerCrux(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'crux',
    {
      title: 'Read Core Web Vitals field data',
      description: CRUX_DESCRIPTION,
      inputSchema: CruxInput,
      outputSchema: CruxOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const origin = originOf(args.url);
        const page = new URL(args.url.trim());
        page.hash = '';
        const formFactor =
          args.form_factor === 'all'
            ? undefined
            : (args.form_factor.toUpperCase() as 'PHONE' | 'DESKTOP' | 'TABLET');

        let target: { url: string } | { origin: string } =
          args.scope === 'page' ? { url: page.href } : { origin };
        let raw = await deps.google.queryCrux({ ...target, formFactor });
        let fallback = false;
        if (raw === null && args.scope === 'page') {
          target = { origin };
          raw = await deps.google.queryCrux({ ...target, formFactor });
          fallback = raw !== null;
        }
        const record = mapCruxRecord(raw);
        if (record === null) {
          return jsonResult(
            {
              found: false,
              scope: args.scope,
              origin_fallback: false,
              key: {
                url: args.scope === 'page' ? page.href : null,
                origin,
                form_factor: args.form_factor === 'all' ? null : args.form_factor,
              },
              collection_period: null,
              metrics: null,
              core_web_vitals_pass: null,
              history: null,
              note: NO_DATA,
            },
            'No data in the Chrome UX Report.',
          );
        }

        let history: z.infer<typeof CruxOutput>['history'] = null;
        if (args.history) {
          history = mapCruxHistory(await deps.google.queryCrux({ ...target, formFactor, history: true }));
        }
        const scope = 'origin' in target ? ('origin' as const) : ('page' as const);
        const result = {
          found: true,
          scope,
          origin_fallback: fallback,
          ...record,
          history,
          note: fallback ? 'The page has no data of its own. The result is for the origin.' : null,
        };
        const verdict =
          record.core_web_vitals_pass === null
            ? 'not enough data for a verdict'
            : record.core_web_vitals_pass
              ? 'Core Web Vitals pass'
              : 'Core Web Vitals do not pass';
        return jsonResult(result, `${scope} data, ${verdict}.`);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
