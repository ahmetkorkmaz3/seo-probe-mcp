import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ToolError, toToolErrorResult } from '../errors/tool-error.js';
import { PSI_CATEGORIES } from '../google/psi.js';
import { LhrSummarySchema, summarizeLhr } from '../lighthouse/summary.js';
import { assertUrlAllowed } from '../net/guard.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import { UrlInput } from './shared.js';

export const LighthouseInput = z.object({
  url: UrlInput.describe(
    'The URL of the page. It can be localhost or a host that only this machine can reach.',
  ),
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

export const LighthouseOutput = LhrSummarySchema.extend({
  url: z.string(),
  strategy: z.enum(['mobile', 'desktop']),
});

export const LIGHTHOUSE_DESCRIPTION = [
  'Runs Lighthouse in a headless Chrome on this machine: scores, lab metrics and failed audits.',
  'Use it for localhost, a staging site, or a host that Google cannot reach. For a public URL, pagespeed also gives field data.',
  'One run takes 15 to 60 seconds. The server does one run at a time.',
  'Lab metrics depend on this machine. Compare only runs from the same machine.',
  'Chrome loads the page with all its scripts and follows its redirects. Run it only on sites that the user trusts.',
].join(' ');

/** A run changes nothing, but two runs can give different numbers, so the tool is not idempotent. */
const ANNOTATIONS = { readOnlyHint: true, idempotentHint: false, openWorldHint: true } as const;

export function registerLighthouse(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'lighthouse',
    {
      title: 'Run Lighthouse in a local Chrome',
      description: LIGHTHOUSE_DESCRIPTION,
      inputSchema: LighthouseInput,
      outputSchema: LighthouseOutput,
      annotations: ANNOTATIONS,
    },
    async (args) => {
      try {
        const url = args.url.trim();
        // The guard examines the first URL. It does not see the redirects and the requests inside Chrome.
        await assertUrlAllowed(url, { allowPrivate: deps.config.allowPrivate });
        const lhr = await deps.lighthouse.run(url, {
          strategy: args.strategy,
          categories: args.categories,
          locale: args.locale,
        });
        const summary = summarizeLhr(lhr, args.max_audits);
        const scores = Object.entries(summary.scores).filter(([, score]) => score !== null);
        if (summary.runtime_error !== null && scores.length === 0) {
          throw new ToolError({
            code: 'LIGHTHOUSE_FAILED',
            message: `Lighthouse could not audit the page. ${summary.runtime_error}`,
            likelyCause: 'Chrome could not load the page, or the page showed no content.',
            nextActions: [
              'Call page_audit for the same URL to see the status and the redirects.',
              'Make sure that the server of the page runs, then do the call again.',
            ],
          });
        }
        const line = scores.map(([name, score]) => `${name} ${score}`).join(', ');
        return jsonResult(
          { ...summary, url, strategy: args.strategy },
          `${args.strategy}: ${line || 'no scores'}.`,
        );
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
