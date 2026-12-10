import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ToolError, toToolErrorResult } from '../errors/tool-error.js';
import type { HttpClient, UserAgentPreset } from '../net/fetch.js';
import { decodeBody } from '../seo/html.js';
import type { Issue } from '../seo/issues.js';
import { parseRobots } from '../seo/robots.js';
import { gunzipCapped, MAX_SITEMAP_ENTRIES, parseSitemap } from '../seo/sitemap.js';
import type { ServerDeps } from '../server.js';
import { jsonResult } from './result.js';
import {
  CHECK_MAX_BYTES,
  createRobotsCache,
  IssueSchema,
  inspectPage,
  mapLimit,
  originOf,
  READ_ONLY,
  REASONS_TEXT,
  ROBOTS_MAX_BYTES,
  rowError,
  UrlInput,
  UserAgentInput,
} from './shared.js';

/** Size cap for one sitemap file on the wire. A larger file gives the entries before the cut. */
const FILE_MAX_BYTES = 15_000_000;
/** One file gets this many times the page time limit (30 seconds with the default configuration). */
const FILE_TIME_FACTOR = 2;
/** All files together get this many times the page time limit (60 seconds with the default configuration). */
const TOTAL_TIME_FACTOR = 4;
const FILE_CONCURRENCY = 3;
const CHECK_CONCURRENCY = 5;
const MAX_DEPTH = 3;
/** The tool keeps this many URLs in memory for the duplicate count, the host list and the sample. */
const MAX_TRACKED_URLS = 250_000;
const MAX_HOSTS = 10;

export const SitemapInput = z.object({
  url: UrlInput.describe(
    'The URL of a sitemap file, or the home page URL. For a home page URL the tool finds the sitemaps in robots.txt, then tries /sitemap.xml.',
  ),
  max_sitemaps: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('The largest number of sitemap files to fetch.'),
  sample: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(10)
    .describe('The number of URLs in the sample. The tool takes them at equal intervals.'),
  check_sample: z
    .boolean()
    .default(false)
    .describe('When true, the tool fetches each sample URL and reports status, redirect and indexability.'),
  user_agent: UserAgentInput,
});

const FileSchema = z.object({
  url: z.string(),
  kind: z.enum(['index', 'urlset', 'invalid', 'error']),
  url_count: z.number().int(),
  child_count: z.number().int().describe('For a sitemap index: the number of sitemap files it lists.'),
  with_lastmod: z.number().int(),
  truncated: z
    .boolean()
    .describe(
      `True when the tool read only the first part of the file: the file is larger than the size cap, has more than ${MAX_SITEMAP_ENTRIES} entries, or was slower than the time limit.`,
    ),
  error: z
    .string()
    .nullable()
    .describe(
      'not_xml, empty, unknown_root, status_<code>, gzip_error, too_deep, or an error code in lower case.',
    ),
});

export const SitemapOutput = z.object({
  source: z.enum(['given', 'robots', 'default']).describe('How the tool found the first sitemap URL.'),
  entry_urls: z.array(z.string()),
  files: z.array(FileSchema),
  files_skipped: z
    .number()
    .int()
    .describe('Sitemap files that the tool did not fetch because of max_sitemaps.'),
  total_urls: z.number().int(),
  unique_urls: z.number().int(),
  duplicate_count: z.number().int(),
  with_lastmod: z.number().int(),
  lastmod_min: z.string().nullable(),
  lastmod_max: z.string().nullable(),
  with_hreflang: z.number().int(),
  with_images: z.number().int(),
  hosts: z.array(z.object({ host: z.string(), count: z.number().int() })),
  sample: z.array(z.string()),
  checks: z
    .array(
      z.object({
        url: z.string(),
        status: z.number().int().nullable(),
        final_url: z.string().nullable(),
        redirected: z.boolean(),
        indexable: z.boolean().nullable(),
        reasons: z.array(z.string()).describe(REASONS_TEXT),
        error: z.object({ code: z.string(), message: z.string() }).nullable(),
      }),
    )
    .nullable()
    .describe('null when check_sample is false.'),
  issues: z.array(IssueSchema),
  truncated: z.boolean().describe('True when the tool did not read all files or all URLs.'),
});

export const SITEMAP_DESCRIPTION = [
  'Reads the sitemap files of a site and gives counts: URLs, duplicates, lastmod range, hosts, hreflang and image entries.',
  'It follows a sitemap index, reads .xml.gz files, and takes a sample of URLs.',
  'With check_sample, it fetches each sample URL and reports the URLs that redirect, fail, or are not indexable.',
  'A response that is not a sitemap (for example an HTML error page) gives a file with the error not_xml.',
].join(' ');

interface FileRow {
  url: string;
  kind: 'index' | 'urlset' | 'invalid' | 'error';
  url_count: number;
  child_count: number;
  with_lastmod: number;
  truncated: boolean;
  error: string | null;
}

interface Totals {
  total: number;
  withLastmod: number;
  withHreflang: number;
  withImages: number;
  foreign: number;
  invalidLoc: number;
  invalidLastmod: number;
  lastmodMin: { text: string; time: number } | null;
  lastmodMax: { text: string; time: number } | null;
  unique: Set<string>;
  tracked: number;
  hosts: Map<string, number>;
  oversized: string[];
}

async function findEntries(
  http: HttpClient,
  url: string,
  userAgent: UserAgentPreset,
  max: number,
): Promise<{ source: 'given' | 'robots' | 'default'; urls: string[]; listed: number }> {
  const origin = originOf(url);
  const parsed = new URL(url.trim());
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    parsed.hash = '';
    return { source: 'given', urls: [parsed.href], listed: 1 };
  }
  const robotsUrl = `${origin}/robots.txt`;
  try {
    const page = await http.get(robotsUrl, {
      userAgent,
      maxBytes: ROBOTS_MAX_BYTES,
      accept: 'text/plain,*/*;q=0.8',
    });
    if (page.status >= 200 && page.status < 300) {
      const listed = new Set<string>();
      for (const line of parseRobots(decodeBody(page.body, page.contentType)).sitemaps) {
        try {
          listed.add(new URL(line, page.finalUrl).href);
        } catch {
          // A sitemap line that is not a URL has no use.
        }
      }
      if (listed.size > 0) return { source: 'robots', urls: [...listed].slice(0, max), listed: listed.size };
    }
  } catch (err) {
    // A refused host is an error for the full call. Other failures mean: try the default location.
    if (err instanceof ToolError && (err.code === 'HOST_NOT_ALLOWED' || err.code === 'INVALID_URL'))
      throw err;
  }
  return { source: 'default', urls: [`${origin}/sitemap.xml`], listed: 1 };
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function sampleOf(urls: string[], size: number): string[] {
  if (size <= 0 || urls.length === 0) return [];
  if (urls.length <= size) return urls;
  return Array.from({ length: size }, (_, i) => urls[Math.floor((i * urls.length) / size)] as string);
}

export function registerSitemap(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'sitemap',
    {
      title: 'Read the sitemaps of a site',
      description: SITEMAP_DESCRIPTION,
      inputSchema: SitemapInput,
      outputSchema: SitemapOutput,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const entries = await findEntries(deps.http, args.url, args.user_agent, args.max_sitemaps);
        const totals: Totals = {
          total: 0,
          withLastmod: 0,
          withHreflang: 0,
          withImages: 0,
          foreign: 0,
          invalidLoc: 0,
          invalidLastmod: 0,
          lastmodMin: null,
          lastmodMax: null,
          unique: new Set(),
          tracked: 0,
          hosts: new Map(),
          oversized: [],
        };

        // A public site must not send the tool to this machine. A loopback address is open only for a
        // call that starts with a loopback URL.
        const local = await deps.http.isLoopback(args.url).catch((err: unknown) => {
          if (err instanceof ToolError && err.code === 'FETCH_FAILED') return false;
          throw err;
        });
        const fileTimeoutMs = deps.config.fetchTimeoutMs * FILE_TIME_FACTOR;
        const totalTimeMs = deps.config.fetchTimeoutMs * TOTAL_TIME_FACTOR;
        const deadline = Date.now() + totalTimeMs;
        /** Too little time for one more file. */
        const outOfTime = (): boolean => deadline - Date.now() < fileTimeoutMs / 4;

        // Gives null when the time limit of the call came before the fetch started.
        const readFile = async (target: {
          url: string;
          depth: number;
        }): Promise<{ row: FileRow; children: string[] } | null> => {
          if (outOfTime()) return null;
          const row: FileRow = {
            url: target.url,
            kind: 'error',
            url_count: 0,
            child_count: 0,
            with_lastmod: 0,
            truncated: false,
            error: null,
          };
          let text: string;
          let fileHost: string | null;
          try {
            const page = await deps.http.get(target.url, {
              userAgent: args.user_agent,
              maxBytes: FILE_MAX_BYTES,
              timeoutMs: Math.min(fileTimeoutMs, deadline - Date.now()),
              // A large file from a slow server gives the entries that came before the time limit.
              partialOnTimeout: true,
              accept: 'application/xml,text/xml,text/plain,*/*;q=0.8',
              loopback: local,
            });
            if (page.status !== 200) {
              row.error = `status_${page.status}`;
              return { row, children: [] };
            }
            row.truncated = page.truncated;
            fileHost = hostOf(page.finalUrl);
            let body: Buffer;
            try {
              // A small gzip file can unpack to gigabytes. The cap for the unpacked data is the wire cap.
              const unpacked = await gunzipCapped(page.body, FILE_MAX_BYTES);
              body = unpacked.body;
              if (unpacked.truncated) row.truncated = true;
            } catch {
              row.error = 'gzip_error';
              return { row, children: [] };
            }
            text = decodeBody(body, page.contentType?.includes('gzip') ? null : page.contentType);
          } catch (err) {
            row.error = rowError(err).code.toLowerCase();
            return { row, children: [] };
          }

          const parsed = parseSitemap(text);
          if (parsed.kind === 'invalid') {
            row.kind = 'invalid';
            row.error = parsed.reason;
            return { row, children: [] };
          }
          // The parser read only the first part of a file that is larger than its limits.
          if (parsed.cut !== undefined) row.truncated = true;
          if (parsed.kind === 'index') {
            row.kind = 'index';
            row.child_count = parsed.sitemaps.length;
            row.with_lastmod = parsed.sitemaps.filter((item) => item.lastmod !== undefined).length;
            if (target.depth + 1 >= MAX_DEPTH) {
              row.error = 'too_deep';
              return { row, children: [] };
            }
            const children: string[] = [];
            for (const item of parsed.sitemaps) {
              try {
                children.push(new URL(item.loc, target.url).href);
              } catch {
                totals.invalidLoc += 1;
              }
            }
            return { row, children };
          }

          row.kind = 'urlset';
          row.url_count = parsed.urls.length;
          if (parsed.cut === 'entries') totals.oversized.push(target.url);
          for (const entry of parsed.urls) {
            totals.total += 1;
            if (entry.alternates > 0) totals.withHreflang += 1;
            if (entry.images > 0) totals.withImages += 1;
            if (entry.lastmod !== undefined) {
              row.with_lastmod += 1;
              totals.withLastmod += 1;
              const time = Date.parse(entry.lastmod);
              if (Number.isNaN(time)) totals.invalidLastmod += 1;
              else {
                if (totals.lastmodMin === null || time < totals.lastmodMin.time) {
                  totals.lastmodMin = { text: entry.lastmod, time };
                }
                if (totals.lastmodMax === null || time > totals.lastmodMax.time) {
                  totals.lastmodMax = { text: entry.lastmod, time };
                }
              }
            }
            const host = hostOf(entry.loc);
            if (host === null) {
              totals.invalidLoc += 1;
              continue;
            }
            if (host !== fileHost) totals.foreign += 1;
            if (totals.tracked < MAX_TRACKED_URLS) {
              totals.tracked += 1;
              totals.unique.add(entry.loc);
              totals.hosts.set(host, (totals.hosts.get(host) ?? 0) + 1);
            }
          }
          return { row, children: [] };
        };

        // Breadth first. The files keep the order: the first URLs, then the files that each index lists.
        const files: FileRow[] = [];
        const seen = new Set(entries.urls);
        let queue = entries.urls.map((url) => ({ url, depth: 0 }));
        let skippedByCap = Math.max(0, entries.listed - entries.urls.length);
        let skippedByTime = 0;
        while (queue.length > 0) {
          const room = args.max_sitemaps - files.length;
          const batch = queue.slice(0, Math.max(0, room));
          skippedByCap += queue.length - batch.length;
          if (batch.length === 0) break;
          const done = await mapLimit(batch, FILE_CONCURRENCY, readFile);
          const next: Array<{ url: string; depth: number }> = [];
          for (const [index, item] of done.entries()) {
            if (item === null) {
              skippedByTime += 1;
              continue;
            }
            files.push(item.row);
            const depth = (batch[index]?.depth ?? 0) + 1;
            for (const child of item.children) {
              if (seen.has(child)) continue;
              seen.add(child);
              next.push({ url: child, depth });
            }
          }
          queue = next;
        }
        const skipped = skippedByCap + skippedByTime;

        const uniqueUrls = [...totals.unique];
        const sample = sampleOf(uniqueUrls, args.sample);
        let checks: z.infer<typeof SitemapOutput>['checks'] = null;
        if (args.check_sample) {
          const robots = createRobotsCache(deps.http, args.user_agent, { loopback: local });
          checks = await mapLimit(sample, CHECK_CONCURRENCY, async (url) => {
            try {
              const { page, indexability } = await inspectPage(deps.http, robots, url, {
                userAgent: args.user_agent,
                maxBytes: CHECK_MAX_BYTES,
                loopback: local,
              });
              return {
                url,
                status: page.status,
                final_url: page.finalUrl,
                redirected: page.redirects.length > 0,
                indexable: indexability.indexable,
                reasons: indexability.reasons,
                error: null,
              };
            } catch (err) {
              return {
                url,
                status: null,
                final_url: null,
                redirected: false,
                indexable: null,
                reasons: [],
                error: rowError(err),
              };
            }
          });
        }

        const issues: Issue[] = [];
        const add = (code: string, severity: Issue['severity'], message: string): void => {
          issues.push({ code, severity, message });
        };
        const some = (urls: string[]): string => urls.slice(0, 3).join(', ');
        const valid = files.filter((file) => file.kind === 'index' || file.kind === 'urlset');
        const failed = files.filter((file) => file.kind === 'invalid' || file.kind === 'error');
        if (valid.length === 0) {
          const hint =
            entries.source === 'given'
              ? 'Give the home page URL to find the sitemap through robots.txt.'
              : 'The site has no sitemap line in robots.txt and no file at /sitemap.xml, or the file did not load.';
          add('sitemap_not_found', 'error', `The tool found no valid sitemap. ${hint}`);
        }
        if (failed.length > 0) {
          add(
            'file_error',
            valid.length === 0 ? 'error' : 'warning',
            `${failed.length} sitemap file(s) did not load or did not parse: ${some(failed.map((file) => `${file.url} (${file.error})`))}.`,
          );
        }
        const tooDeep = files.filter((file) => file.error === 'too_deep');
        if (tooDeep.length > 0) {
          add(
            'index_too_deep',
            'warning',
            `The tool did not follow ${tooDeep.length} nested sitemap index file(s).`,
          );
        }
        if (totals.oversized.length > 0) {
          add(
            'too_many_urls',
            'error',
            `${totals.oversized.length} file(s) have more than ${MAX_SITEMAP_ENTRIES} URLs: ${some(totals.oversized)}.`,
          );
        }
        const duplicates = totals.tracked - totals.unique.size;
        if (duplicates > 0)
          add('duplicate_urls', 'warning', `${duplicates} URL(s) are in the sitemaps more than one time.`);
        if (totals.foreign > 0) {
          add(
            'foreign_host',
            'warning',
            `${totals.foreign} URL(s) are on a host that is not the host of their sitemap file. Search engines can ignore them.`,
          );
        }
        if (totals.invalidLoc > 0)
          add('invalid_loc', 'warning', `${totals.invalidLoc} loc value(s) are not absolute URLs.`);
        if (totals.invalidLastmod > 0) {
          add('lastmod_invalid', 'warning', `${totals.invalidLastmod} lastmod value(s) are not valid dates.`);
        }
        if (totals.total > 0 && totals.withLastmod < totals.total) {
          add(
            'lastmod_missing',
            'info',
            `${totals.total - totals.withLastmod} of ${totals.total} URL(s) have no lastmod.`,
          );
        }
        if (skippedByCap > 0) {
          add(
            'files_skipped',
            'info',
            `The tool did not fetch ${skippedByCap} sitemap file(s). Increase max_sitemaps to read them.`,
          );
        }
        if (skippedByTime > 0) {
          add(
            'time_limit',
            'info',
            `The tool stopped after ${Math.round(totalTimeMs / 1000)} seconds and did not fetch ${skippedByTime} sitemap file(s). Call the tool with the URL of one sitemap file to read it.`,
          );
        }
        const cut = files.filter((file) => file.truncated);
        if (cut.length > 0) {
          add(
            'file_truncated',
            'info',
            `${cut.length} file(s) were larger than a limit of the tool or slower than the time limit: ${some(cut.map((file) => file.url))}. The counts for these files are a lower limit.`,
          );
        }
        if (totals.total > totals.tracked + totals.invalidLoc) {
          add(
            'url_limit',
            'info',
            `The duplicate count, the host list and the sample use the first ${MAX_TRACKED_URLS} URLs.`,
          );
        }
        if (checks) {
          const notIndexable = checks.filter((check) => check.indexable === false);
          const redirected = checks.filter((check) => check.redirected);
          const errored = checks.filter((check) => check.error !== null);
          if (notIndexable.length > 0) {
            add(
              'sample_not_indexable',
              'warning',
              `${notIndexable.length} of ${checks.length} sample URL(s) are not indexable: ${some(notIndexable.map((check) => `${check.url} (${check.reasons.join(', ')})`))}.`,
            );
          }
          if (redirected.length > 0) {
            add(
              'sample_redirected',
              'warning',
              `${redirected.length} of ${checks.length} sample URL(s) redirect: ${some(redirected.map((check) => check.url))}. A sitemap must list final URLs.`,
            );
          }
          if (errored.length > 0) {
            add(
              'sample_failed',
              'warning',
              `${errored.length} of ${checks.length} sample URL(s) gave no response: ${some(errored.map((check) => `${check.url} (${check.error?.code})`))}.`,
            );
          }
        }

        const hosts = [...totals.hosts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, MAX_HOSTS)
          .map(([host, count]) => ({ host, count }));
        const truncated =
          skipped > 0 ||
          files.some((file) => file.truncated) ||
          totals.total > totals.tracked + totals.invalidLoc;
        const result = {
          source: entries.source,
          entry_urls: entries.urls,
          files,
          files_skipped: skipped,
          total_urls: totals.total,
          unique_urls: totals.unique.size,
          duplicate_count: duplicates,
          with_lastmod: totals.withLastmod,
          lastmod_min: totals.lastmodMin?.text ?? null,
          lastmod_max: totals.lastmodMax?.text ?? null,
          with_hreflang: totals.withHreflang,
          with_images: totals.withImages,
          hosts,
          sample,
          checks,
          issues,
          truncated,
        };
        const line = `${files.length} file(s), ${totals.total} URL(s), ${totals.unique.size} unique, ${issues.length} issue(s).`;
        return jsonResult(result, line);
      } catch (err) {
        return toToolErrorResult(err);
      }
    },
  );
}
