import { z } from 'zod';

const Score = z.number().int().nullable().describe('From 0 to 100. null when the category did not run.');
const Metric = z.number().nullable();

export const LhrSummarySchema = z.object({
  lighthouse_version: z.string().nullable(),
  final_url: z.string().nullable(),
  fetch_time: z.string().nullable(),
  form_factor: z.string().nullable(),
  scores: z.object({ performance: Score, accessibility: Score, best_practices: Score, seo: Score }),
  lab: z
    .object({ lcp_ms: Metric, cls: Metric, tbt_ms: Metric, fcp_ms: Metric, si_ms: Metric })
    .describe('Lab metrics of this one run. They are not field data from real users.'),
  failed_audits: z
    .array(
      z.object({
        id: z.string(),
        category: z.string(),
        title: z.string(),
        score: z.number().int().nullable(),
        display_value: z.string().nullable(),
      }),
    )
    .describe('Audits with a score below 90. SEO audits come first, then the lowest score.'),
  failed_audit_count: z.number().int().describe('The full number of failed audits, before the cut.'),
  warnings: z.array(z.string()),
  runtime_error: z.string().nullable(),
});
export type LhrSummary = z.infer<typeof LhrSummarySchema>;

const CATEGORIES = [
  ['seo', 'seo'],
  ['performance', 'performance'],
  ['accessibility', 'accessibility'],
  ['best-practices', 'best_practices'],
] as const;
/** Audits in these groups are metrics (the lab block has them) or are not in the report. */
const SKIP_GROUPS = new Set(['metrics', 'hidden']);
const SKIP_MODES = new Set(['manual', 'notApplicable', 'informative', 'error']);
const PASS_SCORE = 0.9;
const MAX_WARNINGS = 5;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max = 300): string | null {
  return typeof value === 'string' && value !== '' ? value.slice(0, max) : null;
}

function percent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;
}

/**
 * Makes a short summary of a Lighthouse result. The input is the `lhr` object of a Lighthouse run or
 * the `lighthouseResult` of PageSpeed Insights. Fields that the input does not have become null.
 */
export function summarizeLhr(lhr: unknown, maxAudits = 10): LhrSummary {
  const root = isRecord(lhr) ? lhr : {};
  const categories = isRecord(root.categories) ? root.categories : {};
  const audits = isRecord(root.audits) ? root.audits : {};
  const settings = isRecord(root.configSettings) ? root.configSettings : {};

  const category = (key: string): Json => {
    const value = categories[key];
    return isRecord(value) ? value : {};
  };
  const numeric = (id: string, digits = 0): number | null => {
    const audit = audits[id];
    const value = isRecord(audit) ? audit.numericValue : null;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  };

  const failed: LhrSummary['failed_audits'] = [];
  const seen = new Set<string>();
  for (const [key, label] of CATEGORIES) {
    const refs = category(key).auditRefs;
    const rows: Array<{ weight: number; row: LhrSummary['failed_audits'][number] }> = [];
    for (const ref of Array.isArray(refs) ? refs : []) {
      if (!isRecord(ref) || typeof ref.id !== 'string') continue;
      if (typeof ref.group === 'string' && SKIP_GROUPS.has(ref.group)) continue;
      const audit = audits[ref.id];
      if (!isRecord(audit) || seen.has(ref.id)) continue;
      if (typeof audit.score !== 'number' || audit.score >= PASS_SCORE) continue;
      if (typeof audit.scoreDisplayMode === 'string' && SKIP_MODES.has(audit.scoreDisplayMode)) continue;
      seen.add(ref.id);
      rows.push({
        weight: typeof ref.weight === 'number' ? ref.weight : 0,
        row: {
          id: ref.id,
          category: label,
          title: text(audit.title, 200) ?? ref.id,
          score: percent(audit.score),
          display_value: text(audit.displayValue, 200),
        },
      });
    }
    rows.sort((a, b) => b.weight - a.weight || (a.row.score ?? 0) - (b.row.score ?? 0));
    failed.push(...rows.map((item) => item.row));
  }

  const runtime = isRecord(root.runtimeError) ? root.runtimeError : {};
  const code = text(runtime.code);
  const runtimeError =
    code !== null && code !== 'NO_ERROR' ? [code, text(runtime.message)].filter(Boolean).join(': ') : null;
  const warnings = (Array.isArray(root.runWarnings) ? root.runWarnings : [])
    .map((warning) => text(warning))
    .filter((warning): warning is string => warning !== null)
    .slice(0, MAX_WARNINGS);

  return {
    lighthouse_version: text(root.lighthouseVersion, 40),
    final_url: text(root.finalDisplayedUrl, 2048) ?? text(root.finalUrl, 2048),
    fetch_time: text(root.fetchTime, 40),
    form_factor: text(settings.formFactor, 20),
    scores: {
      performance: percent(category('performance').score),
      accessibility: percent(category('accessibility').score),
      best_practices: percent(category('best-practices').score),
      seo: percent(category('seo').score),
    },
    lab: {
      lcp_ms: numeric('largest-contentful-paint'),
      cls: numeric('cumulative-layout-shift', 3),
      tbt_ms: numeric('total-blocking-time'),
      fcp_ms: numeric('first-contentful-paint'),
      si_ms: numeric('speed-index'),
    },
    failed_audits: failed.slice(0, Math.max(0, maxAudits)),
    failed_audit_count: failed.length,
    warnings,
    runtime_error: runtimeError,
  };
}
