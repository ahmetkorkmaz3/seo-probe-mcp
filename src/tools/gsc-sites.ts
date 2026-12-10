import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toToolErrorResult } from '../errors/tool-error.js';
import { isRecord } from '../google/http.js';
import type { ServerDeps } from '../server.js';
import { text } from './gsc-shared.js';
import { jsonResult } from './result.js';
import { READ_ONLY } from './shared.js';

/** A Google account can have 1,000 properties. The result shows this many. */
const MAX_SITES = 500;

export const GscSitesInput = z.object({});

export const GscSitesOutput = z.object({
  sites: z.array(
    z.object({
      site_url: z.string().describe('Use this value as site_url in the other gsc tools.'),
      type: z.enum(['domain', 'url_prefix']),
      permission_level: z.string(),
      usable: z.boolean().describe('False for a property that the account did not verify. It has no data.'),
    }),
  ),
  count: z.number().int().describe('The number of all properties of the account.'),
  truncated: z.boolean().describe(`True when the account has more than ${MAX_SITES} properties.`),
});

export const GSC_SITES_DESCRIPTION = [
  'Lists the Search Console properties that the Google account of the user can read.',
  'Call it first. The other gsc tools need a site_url exactly as this list shows it.',
  'The tool needs Google credentials on this machine (Application Default Credentials).',
].join(' ');

export function registerGscSites(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'gsc_sites',
    {
      title: 'List Search Console properties',
      description: GSC_SITES_DESCRIPTION,
      inputSchema: GscSitesInput,
      outputSchema: GscSitesOutput,
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const raw = await deps.google.listSites();
        const entries = isRecord(raw) && Array.isArray(raw.siteEntry) ? raw.siteEntry : [];
        const sites: z.infer<typeof GscSitesOutput>['sites'] = [];
        for (const entry of entries) {
          const siteUrl = isRecord(entry) ? text(entry.siteUrl) : null;
          if (!isRecord(entry) || siteUrl === null) continue;
          const level = text(entry.permissionLevel) ?? 'unknown';
          sites.push({
            site_url: siteUrl,
            type: siteUrl.startsWith('sc-domain:') ? 'domain' : 'url_prefix',
            permission_level: level,
            usable: level !== 'siteUnverifiedUser',
          });
        }
        return jsonResult(
          { sites: sites.slice(0, MAX_SITES), count: sites.length, truncated: sites.length > MAX_SITES },
          `${sites.length} Search Console property(ies).`,
        );
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
