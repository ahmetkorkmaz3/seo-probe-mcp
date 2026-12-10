import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { summarizeLhr } from '../../src/lighthouse/summary.js';

const psi = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../fixtures/google/psi.json'), 'utf8'),
) as { lighthouseResult: Record<string, unknown> };
const lhr = psi.lighthouseResult;

describe('summarizeLhr', () => {
  it('gives the scores from 0 to 100 and null for a category that did not run', () => {
    expect(summarizeLhr(lhr).scores).toEqual({
      performance: 46,
      accessibility: null,
      best_practices: null,
      seo: 92,
    });
  });

  it('gives the lab metrics as numbers', () => {
    expect(summarizeLhr(lhr).lab).toEqual({
      lcp_ms: 6234,
      cls: 0.083,
      tbt_ms: 488,
      fcp_ms: 2815,
      si_ms: 5121,
    });
  });

  it('gives the run data', () => {
    expect(summarizeLhr(lhr)).toMatchObject({
      lighthouse_version: '13.0.1',
      final_url: 'https://www.example.com/',
      fetch_time: '2026-12-10T09:00:00.000Z',
      form_factor: 'mobile',
      warnings: ['The page loaded too slowly to finish within the time limit.'],
      runtime_error: null,
    });
  });

  it('lists the failed audits: SEO first, then the lowest score', () => {
    const summary = summarizeLhr(lhr);
    expect(summary.failed_audits).toEqual([
      {
        id: 'meta-description',
        category: 'seo',
        title: 'Document does not have a meta description',
        score: 0,
        display_value: null,
      },
      {
        id: 'render-blocking-insight',
        category: 'performance',
        title: 'Render blocking requests',
        score: 0,
        display_value: 'Est savings of 600 ms',
      },
      {
        id: 'unused-javascript',
        category: 'performance',
        title: 'Reduce unused JavaScript',
        score: 50,
        display_value: 'Est savings of 310 KiB',
      },
    ]);
    expect(summary.failed_audit_count).toBe(3);
  });

  it('leaves out metric audits, hidden audits, manual audits and audits that passed', () => {
    const ids = summarizeLhr(lhr).failed_audits.map((audit) => audit.id);
    expect(ids).not.toContain('largest-contentful-paint');
    expect(ids).not.toContain('interactive');
    expect(ids).not.toContain('structured-data');
    expect(ids).not.toContain('image-delivery-insight');
  });

  it('cuts the list at maxAudits and keeps the full count', () => {
    const summary = summarizeLhr(lhr, 1);
    expect(summary.failed_audits.map((audit) => audit.id)).toEqual(['meta-description']);
    expect(summary.failed_audit_count).toBe(3);
  });

  it('reports a runtime error', () => {
    const failed = {
      ...lhr,
      runtimeError: { code: 'NO_FCP', message: 'The page did not paint any content.' },
    };
    expect(summarizeLhr(failed).runtime_error).toBe('NO_FCP: The page did not paint any content.');
  });

  it.each([[null], [undefined], ['text'], [{}], [{ categories: 5, audits: [] }]])(
    'gives an empty summary for the input %j',
    (input) => {
      expect(summarizeLhr(input)).toEqual({
        lighthouse_version: null,
        final_url: null,
        fetch_time: null,
        form_factor: null,
        scores: { performance: null, accessibility: null, best_practices: null, seo: null },
        lab: { lcp_ms: null, cls: null, tbt_ms: null, fcp_ms: null, si_ms: null },
        failed_audits: [],
        failed_audit_count: 0,
        warnings: [],
        runtime_error: null,
      });
    },
  );
});
