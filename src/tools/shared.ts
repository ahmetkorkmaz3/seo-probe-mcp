import { isIP } from 'node:net';
import { z } from 'zod';
import { ToolError } from '../errors/tool-error.js';
import { type FetchedPage, type HttpClient, USER_AGENT_PRESETS, type UserAgentPreset } from '../net/fetch.js';
import { classifyAddress } from '../net/guard.js';
import { decodeBody, extractSignals, type PageSignals } from '../seo/html.js';
import { type Indexability, judgeIndexability } from '../seo/indexability.js';
import { parseRobots, type RobotsFile, testRobots } from '../seo/robots.js';

export const UrlInput = z.string().min(1).max(2048);

export const UserAgentInput = z
  .enum(USER_AGENT_PRESETS)
  .default('default')
  .describe(
    'The User-Agent header of the requests. "default" names this server. "googlebot" and "googlebot_mobile" show what a server sends for that header. "browser" helps when a server blocks unknown clients.',
  );

export const IssueSchema = z.object({
  code: z.string(),
  severity: z.enum(['error', 'warning', 'info']),
  message: z.string(),
});

export const RedirectSchema = z.object({
  url: z.string().describe('The URL that answered with a redirect.'),
  status: z.number().int(),
});

export const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: true } as const;

/** Google reads the first 500 KiB of a robots.txt file. */
export const ROBOTS_MAX_BYTES = 512_000;
/** Size cap for a page that a tool examines in a batch. The head of the document is enough. */
export const CHECK_MAX_BYTES = 1_000_000;

/** Gives the origin of an http or https URL. Throws INVALID_URL for other text. */
export function originOf(raw: string): string {
  let url: URL | null = null;
  try {
    url = new URL(raw.trim());
  } catch {
    url = null;
  }
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new ToolError({
      code: 'INVALID_URL',
      message: `"${raw.slice(0, 200)}" is not an absolute http or https URL.`,
      likelyCause: 'The URL has no scheme, or the scheme is not http or https.',
      nextActions: ['Give an absolute URL, for example https://www.example.com/page.'],
    });
  }
  return url.origin;
}

const LOCAL_NAME = /(^|\.)(localhost|local|test|internal|lan|home|example|invalid)$/;

/** Throws INVALID_PARAMS when a server of Google cannot reach the host of the URL. */
export function assertPublicHost(raw: string, service: string): void {
  const host = new URL(raw.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isAddress = isIP(host) !== 0;
  const local = isAddress ? classifyAddress(host) !== 'public' : !host.includes('.') || LOCAL_NAME.test(host);
  if (!local) return;
  throw new ToolError({
    code: 'INVALID_PARAMS',
    message: `${service} runs on servers of Google. They cannot reach the host "${host}".`,
    likelyCause: 'The URL points to this machine or to a private network.',
    nextActions: ['Use the lighthouse tool for this URL. It runs Chrome on this machine.'],
  });
}

/** Runs `fn` for each item, at most `limit` at a time. The results keep the order of the items. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export interface RobotsCache {
  /** The robots.txt answer for Googlebot. `null` when the file did not load (server error or network error). */
  allowed(url: string): Promise<boolean | null>;
}

/** Loads each robots.txt file one time for one tool call. */
export function createRobotsCache(http: HttpClient, userAgent: UserAgentPreset): RobotsCache {
  const files = new Map<string, Promise<RobotsFile | 'none' | 'unknown'>>();
  const load = async (origin: string): Promise<RobotsFile | 'none' | 'unknown'> => {
    try {
      const page = await http.get(`${origin}/robots.txt`, {
        userAgent,
        maxBytes: ROBOTS_MAX_BYTES,
        accept: 'text/plain,*/*;q=0.8',
      });
      if (page.status >= 200 && page.status < 300)
        return parseRobots(decodeBody(page.body, page.contentType));
      if (page.status >= 400 && page.status < 500 && page.status !== 429) return 'none';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  };
  return {
    async allowed(url) {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return null;
      }
      let file = files.get(origin);
      if (!file) {
        file = load(origin);
        files.set(origin, file);
      }
      const resolved = await file;
      if (resolved === 'unknown') return null;
      if (resolved === 'none') return true;
      return testRobots(resolved, 'Googlebot', url).allowed;
    },
  };
}

export function isHtmlResponse(page: FetchedPage): boolean {
  const type = page.contentType?.toLowerCase() ?? '';
  if (type) return type.includes('html');
  return page.body.subarray(0, 200).toString('latin1').trimStart().startsWith('<');
}

export interface Inspection {
  page: FetchedPage;
  isHtml: boolean;
  /** `null` when the final response is not a 200 HTML page. */
  signals: PageSignals | null;
  xRobotsTag: string | null;
  robotsAllowed: boolean | null;
  indexability: Indexability;
}

/** Fetches one URL and gives its page signals and its indexability. */
export async function inspectPage(
  http: HttpClient,
  robots: RobotsCache,
  url: string,
  opts: { userAgent: UserAgentPreset; maxBytes?: number },
): Promise<Inspection> {
  const page = await http.get(url, {
    userAgent: opts.userAgent,
    ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
  });
  const isHtml = isHtmlResponse(page);
  const signals =
    isHtml && page.status === 200
      ? extractSignals(decodeBody(page.body, page.contentType), page.finalUrl)
      : null;

  // A crawler must be able to fetch the first URL and the final URL.
  const first = await robots.allowed(page.url);
  const last = page.finalUrl === page.url ? first : await robots.allowed(page.finalUrl);
  const robotsAllowed =
    first === false || last === false ? false : first === null || last === null ? null : true;

  const xRobotsTag = page.headers.get('x-robots-tag');
  const indexability = judgeIndexability({
    status: page.status,
    robotsMeta: signals?.robots_meta ?? null,
    xRobotsTag,
    canonical: signals?.canonical ?? null,
    finalUrl: page.finalUrl,
    robotsAllowed,
  });
  return { page, isHtml, signals, xRobotsTag, robotsAllowed, indexability };
}

/** The short form of an error for one row of a batch result. */
export function rowError(err: unknown): { code: string; message: string } {
  if (err instanceof ToolError) return { code: err.code, message: err.message };
  return { code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) };
}
