import { z } from 'zod';
import type { Config } from '../config.js';
import { googleCall, isRecord } from './http.js';

export const PSI_CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'] as const;
export type PsiCategory = (typeof PSI_CATEGORIES)[number];

export interface PagespeedParams {
  url: string;
  strategy: 'mobile' | 'desktop';
  categories: readonly PsiCategory[];
  locale?: string | undefined;
}

export interface GoogleContext {
  config: Config;
  fetch: typeof fetch;
}

/** A PageSpeed Insights run includes a full Lighthouse run on a Google server. */
const PSI_TIMEOUT_MS = 90_000;

/** Runs PageSpeed Insights for one URL and gives the raw answer. The API key is optional. */
export async function runPagespeed(ctx: GoogleContext, params: PagespeedParams): Promise<unknown> {
  const key = ctx.config.googleApiKey;
  const target = new URL(ctx.config.endpoints.psi);
  target.searchParams.set('url', params.url);
  target.searchParams.set('strategy', params.strategy.toUpperCase());
  for (const category of params.categories) {
    target.searchParams.append('category', category.toUpperCase().replace('-', '_'));
  }
  if (params.locale) target.searchParams.set('locale', params.locale);

  const { json } = await googleCall(
    {
      api: 'PageSpeed Insights',
      method: 'GET',
      url: target.href,
      // The key goes in a header, not in the URL, so that logs and error text do not show it.
      ...(key ? { headers: { 'x-goog-api-key': key }, secrets: [key] } : {}),
      timeoutMs: PSI_TIMEOUT_MS,
      quotaHint: key
        ? 'The key reached its quota. Examine the quota of the PageSpeed Insights API in Google Cloud Console.'
        : 'Set SEO_PROBE_GOOGLE_API_KEY to a Google API key. A call with no key uses a small quota that all users share.',
      permissionHints: [
        'Make sure that the PageSpeed Insights API is on for the Google Cloud project of the key.',
        'Make sure that the key has no API limit or address limit that blocks this call.',
        // GOOGLE_API_KEY often holds a key for a different Google product.
        'If the key in SEO_PROBE_GOOGLE_API_KEY or GOOGLE_API_KEY is for a different Google product, remove it for this server. The pagespeed tool works with no key.',
      ],
    },
    ctx.fetch,
  );
  return json;
}

const Rating = z.enum(['good', 'needs_improvement', 'poor']);
const FieldMetric = z.object({ p75: z.number(), rating: Rating.nullable() }).nullable();

export const FieldDataSchema = z.object({
  overall: Rating.nullable(),
  lcp_ms: FieldMetric,
  inp_ms: FieldMetric,
  cls: FieldMetric,
  fcp_ms: FieldMetric,
  ttfb_ms: FieldMetric,
});
export type FieldData = z.infer<typeof FieldDataSchema>;

const RATINGS: Record<string, z.infer<typeof Rating>> = {
  FAST: 'good',
  AVERAGE: 'needs_improvement',
  SLOW: 'poor',
};

/** Maps `loadingExperience` of a PageSpeed Insights answer. Gives null when Google has no field data. */
export function mapLoadingExperience(value: unknown): FieldData | null {
  if (!isRecord(value) || !isRecord(value.metrics)) return null;
  const metrics = value.metrics;
  if (Object.keys(metrics).length === 0) return null;
  const metric = (name: string, divisor = 1): z.infer<typeof FieldMetric> => {
    const entry = metrics[name];
    if (!isRecord(entry) || typeof entry.percentile !== 'number') return null;
    return {
      p75: entry.percentile / divisor,
      rating: typeof entry.category === 'string' ? (RATINGS[entry.category] ?? null) : null,
    };
  };
  return {
    overall: typeof value.overall_category === 'string' ? (RATINGS[value.overall_category] ?? null) : null,
    lcp_ms: metric('LARGEST_CONTENTFUL_PAINT_MS'),
    inp_ms: metric('INTERACTION_TO_NEXT_PAINT'),
    // The API gives the layout shift score times 100.
    cls: metric('CUMULATIVE_LAYOUT_SHIFT_SCORE', 100),
    fcp_ms: metric('FIRST_CONTENTFUL_PAINT_MS'),
    ttfb_ms: metric('EXPERIMENTAL_TIME_TO_FIRST_BYTE'),
  };
}
