import { z } from 'zod';
import { ToolError } from '../errors/tool-error.js';
import { googleCall, isRecord } from './http.js';
import type { GoogleContext } from './psi.js';

export interface CruxParams {
  /** A page URL. Give `url` or `origin`, not the two. */
  url?: string | undefined;
  origin?: string | undefined;
  formFactor?: 'PHONE' | 'DESKTOP' | 'TABLET' | undefined;
  /** When true, the call asks for the weekly history. */
  history?: boolean | undefined;
}

const CRUX_TIMEOUT_MS = 20_000;

/** Asks the Chrome UX Report API for one record. Gives null when the API has no data (status 404). */
export async function queryCrux(ctx: GoogleContext, params: CruxParams): Promise<unknown | null> {
  const key = ctx.config.googleApiKey;
  if (!key) {
    throw new ToolError({
      code: 'MISSING_GOOGLE_API_KEY',
      message: 'The Chrome UX Report API needs a Google API key, and the server has none.',
      likelyCause: 'The environment variable SEO_PROBE_GOOGLE_API_KEY is not set for the MCP server.',
      nextActions: [
        'Ask the user to make an API key in Google Cloud Console and to turn on the Chrome UX Report API.',
        'Ask the user to set SEO_PROBE_GOOGLE_API_KEY in the configuration of the MCP server, then to start the server again.',
        'Use the pagespeed tool in the meantime. It gives field data with no key.',
      ],
    });
  }
  const method = params.history ? 'queryHistoryRecord' : 'queryRecord';
  const { status, json } = await googleCall(
    {
      api: 'Chrome UX Report',
      method: 'POST',
      url: `${ctx.config.endpoints.crux}/records:${method}`,
      headers: { 'x-goog-api-key': key },
      secrets: [key],
      body: {
        ...(params.url !== undefined ? { url: params.url } : { origin: params.origin }),
        ...(params.formFactor ? { formFactor: params.formFactor } : {}),
      },
      timeoutMs: CRUX_TIMEOUT_MS,
      accept: [404],
      quotaHint: 'The Chrome UX Report API permits 150 calls in one minute for each project.',
      permissionHints: [
        'Ask the user to turn on the Chrome UX Report API for the Google Cloud project of the key.',
      ],
    },
    ctx.fetch,
  );
  return status === 404 ? null : json;
}

const Rating = z.enum(['good', 'needs_improvement', 'poor']);
const CruxMetric = z
  .object({
    p75: z.number(),
    rating: Rating,
    good: z.number().describe('The share of page loads with a good value, from 0 to 1.'),
    needs_improvement: z.number(),
    poor: z.number(),
  })
  .nullable();

export const CruxMetricsSchema = z.object({
  lcp_ms: CruxMetric,
  inp_ms: CruxMetric,
  cls: CruxMetric,
  fcp_ms: CruxMetric,
  ttfb_ms: CruxMetric,
});
export type CruxMetrics = z.infer<typeof CruxMetricsSchema>;

export const CruxKeySchema = z.object({
  url: z.string().nullable(),
  origin: z.string().nullable(),
  form_factor: z.string().nullable().describe('null means all device types together.'),
});

export const CruxPeriodSchema = z.object({ first_date: z.string(), last_date: z.string() });

export const CruxHistoryRowSchema = z.object({
  first_date: z.string(),
  last_date: z.string(),
  lcp_ms: z.number().nullable(),
  inp_ms: z.number().nullable(),
  cls: z.number().nullable(),
  fcp_ms: z.number().nullable(),
  ttfb_ms: z.number().nullable(),
});
export type CruxHistoryRow = z.infer<typeof CruxHistoryRowSchema>;

/** Output name, API name, and the limits of Google for "good" and "poor". */
const METRICS = [
  ['lcp_ms', 'largest_contentful_paint', 2500, 4000],
  ['inp_ms', 'interaction_to_next_paint', 200, 500],
  ['cls', 'cumulative_layout_shift', 0.1, 0.25],
  ['fcp_ms', 'first_contentful_paint', 1800, 3000],
  ['ttfb_ms', 'experimental_time_to_first_byte', 800, 1800],
] as const;

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toDate(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const { year, month, day } = value;
  if (typeof year !== 'number' || typeof month !== 'number' || typeof day !== 'number') return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function toPeriod(value: unknown): z.infer<typeof CruxPeriodSchema> | null {
  if (!isRecord(value)) return null;
  const first = toDate(value.firstDate);
  const last = toDate(value.lastDate);
  return first !== null && last !== null ? { first_date: first, last_date: last } : null;
}

const share = (value: unknown): number => Math.round((toNumber(value) ?? 0) * 1000) / 1000;

export interface CruxRecord {
  key: z.infer<typeof CruxKeySchema>;
  collection_period: z.infer<typeof CruxPeriodSchema> | null;
  metrics: CruxMetrics;
  core_web_vitals_pass: boolean | null;
}

/** Maps the answer of `records:queryRecord`. Gives null when the answer has no record. */
export function mapCruxRecord(json: unknown): CruxRecord | null {
  const record = isRecord(json) && isRecord(json.record) ? json.record : null;
  if (record === null) return null;
  const source = isRecord(record.metrics) ? record.metrics : {};
  const metrics: CruxMetrics = { lcp_ms: null, inp_ms: null, cls: null, fcp_ms: null, ttfb_ms: null };
  for (const [name, apiName, good, poor] of METRICS) {
    const entry = source[apiName];
    if (!isRecord(entry) || !isRecord(entry.percentiles)) continue;
    const p75 = toNumber(entry.percentiles.p75);
    if (p75 === null) continue;
    const bins = Array.isArray(entry.histogram) ? entry.histogram : [];
    const density = (index: number): number => {
      const bin: unknown = bins[index];
      return isRecord(bin) ? share(bin.density) : 0;
    };
    metrics[name] = {
      p75,
      rating: p75 <= good ? 'good' : p75 <= poor ? 'needs_improvement' : 'poor',
      good: density(0),
      needs_improvement: density(1),
      poor: density(2),
    };
  }
  const key = isRecord(record.key) ? record.key : {};
  // Google asks for good LCP, INP and CLS. A page with no input from users has no INP.
  const pass =
    metrics.lcp_ms === null || metrics.cls === null
      ? null
      : metrics.lcp_ms.rating === 'good' &&
        metrics.cls.rating === 'good' &&
        (metrics.inp_ms === null || metrics.inp_ms.rating === 'good');
  return {
    key: {
      url: typeof key.url === 'string' ? key.url : null,
      origin: typeof key.origin === 'string' ? key.origin : null,
      form_factor: typeof key.formFactor === 'string' ? key.formFactor.toLowerCase() : null,
    },
    collection_period: toPeriod(record.collectionPeriod),
    metrics,
    core_web_vitals_pass: pass,
  };
}

/** Maps the answer of `records:queryHistoryRecord`: one row for each period, the oldest first. */
export function mapCruxHistory(json: unknown): CruxHistoryRow[] {
  const record = isRecord(json) && isRecord(json.record) ? json.record : null;
  if (record === null || !Array.isArray(record.collectionPeriods)) return [];
  const source = isRecord(record.metrics) ? record.metrics : {};
  const series = (apiName: string): unknown[] => {
    const entry = source[apiName];
    const timeseries =
      isRecord(entry) && isRecord(entry.percentilesTimeseries) ? entry.percentilesTimeseries : {};
    return Array.isArray(timeseries.p75s) ? timeseries.p75s : [];
  };
  const columns = METRICS.map(([name, apiName]) => [name, series(apiName)] as const);
  const rows: CruxHistoryRow[] = [];
  for (const [index, value] of record.collectionPeriods.entries()) {
    const period = toPeriod(value);
    if (period === null) continue;
    const row: CruxHistoryRow = {
      ...period,
      lcp_ms: null,
      inp_ms: null,
      cls: null,
      fcp_ms: null,
      ttfb_ms: null,
    };
    for (const [name, values] of columns) row[name] = toNumber(values[index]);
    rows.push(row);
  }
  return rows;
}
