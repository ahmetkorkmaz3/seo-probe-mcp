import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { isRecord } from '../google/http.js';
import type { ServerDeps } from '../server.js';
import { count, normalizeSiteUrl, SiteUrlInput, text } from './gsc-shared.js';
import { jsonResult } from './result.js';
import { READ_ONLY } from './shared.js';

const MAX_SITEMAPS = 200;

export const GscSitemapsInput = z.object({ site_url: SiteUrlInput });

export const GscSitemapsOutput = z.object({
  site_url: z.string(),
  sitemaps: z.array(
    z.object({
      path: z.string(),
      type: z.string().nullable(),
      is_index: z.boolean(),
      is_pending: z.boolean().describe('True when Google did not process the sitemap yet.'),
      last_submitted: z.string().nullable(),
      last_downloaded: z.string().nullable(),
      errors: z.number().int(),
      warnings: z.number().int(),
      contents: z.array(z.object({ type: z.string(), submitted: z.number().int() })),
    }),
  ),
  count: z.number().int(),
});

export const GSC_SITEMAPS_DESCRIPTION = [
  'Lists the sitemaps that the property submitted to Search Console: last download by Google, error and warning counts, and the number of submitted URLs for each content type.',
  'Use the sitemap tool to read the sitemap files themselves.',
].join(' ');

export function registerGscSitemaps(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'gsc_sitemaps',
    {
      title: 'List sitemaps in Search Console',
      description: GSC_SITEMAPS_DESCRIPTION,
      inputSchema: GscSitemapsInput,
      outputSchema: GscSitemapsOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const siteUrl = normalizeSiteUrl(args.site_url);
        const raw = await deps.google.listSitemaps(siteUrl);
        const entries = isRecord(raw) && Array.isArray(raw.sitemap) ? raw.sitemap : [];
        const sitemaps: z.infer<typeof GscSitemapsOutput>['sitemaps'] = [];
        for (const entry of entries.slice(0, MAX_SITEMAPS)) {
          const path = isRecord(entry) ? text(entry.path) : null;
          if (!isRecord(entry) || path === null) continue;
          const contents: Array<{ type: string; submitted: number }> = [];
          for (const item of Array.isArray(entry.contents) ? entry.contents : []) {
            const type = isRecord(item) ? text(item.type) : null;
            if (isRecord(item) && type !== null) contents.push({ type, submitted: count(item.submitted) });
          }
          sitemaps.push({
            path,
            type: text(entry.type),
            is_index: entry.isSitemapsIndex === true,
            is_pending: entry.isPending === true,
            last_submitted: text(entry.lastSubmitted),
            last_downloaded: text(entry.lastDownloaded),
            errors: count(entry.errors),
            warnings: count(entry.warnings),
            contents,
          });
        }
        const withErrors = sitemaps.filter((sitemap) => sitemap.errors > 0).length;
        return jsonResult(
          { site_url: siteUrl, sitemaps, count: sitemaps.length },
          `${sitemaps.length} sitemap(s), ${withErrors} with errors.`,
        );
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
