import type { Config } from '../config.js';
import { ToolError } from '../errors/tool-error.js';
import { VERSION } from '../version.js';
import { assertUrlAllowed, type LookupFn } from './guard.js';

export const USER_AGENT_PRESETS = ['default', 'googlebot', 'googlebot_mobile', 'browser'] as const;
export type UserAgentPreset = (typeof USER_AGENT_PRESETS)[number];

const CHROME = 'Chrome/131.0.0.0';

/** A preset changes only the User-Agent header. A server that verifies Googlebot by IP address still sees a normal client. */
export const USER_AGENTS: Record<UserAgentPreset, string> = {
  default: `seo-probe-mcp/${VERSION} (+https://github.com/ahmetkorkmaz3/seo-probe-mcp)`,
  googlebot: `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) ${CHROME} Safari/537.36`,
  googlebot_mobile: `Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME} Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)`,
  browser: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME} Safari/537.36`,
};

export const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

export interface RedirectHop {
  /** The URL that answered with a redirect. */
  url: string;
  status: number;
}

export interface FetchedPage {
  /** The URL the caller gave, in normalized form. */
  url: string;
  /** The URL that gave the final response. */
  finalUrl: string;
  status: number;
  headers: Headers;
  redirects: RedirectHop[];
  body: Buffer;
  /** True when the body was longer than the size cap. */
  truncated: boolean;
  contentType: string | null;
}

export interface GetOptions {
  userAgent?: UserAgentPreset;
  maxBytes?: number;
  /** Time limit for the full request, all redirect hops included. */
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
}

export interface HttpClient {
  get(url: string, opts?: GetOptions): Promise<FetchedPage>;
}

export interface HttpClientDeps {
  lookup?: LookupFn;
  fetch?: typeof fetch;
}

function fetchError(err: unknown, url: string, timeoutMs: number): ToolError {
  if (err instanceof ToolError) return err;
  const name = err instanceof Error ? err.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new ToolError({
      code: 'TIMEOUT',
      message: `The request to ${url} did not finish in ${timeoutMs} ms.`,
      likelyCause: 'The server is slow, or it does not answer this client.',
      retryable: true,
      nextActions: [
        'Retry one time.',
        'If the server blocks unknown clients, call again with user_agent "browser".',
      ],
      details: { url },
    });
  }
  const cause =
    err instanceof Error ? (err.cause as { code?: string; message?: string } | undefined) : undefined;
  const reason = cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
  return new ToolError({
    code: 'FETCH_FAILED',
    message: `The request to ${url} failed.`,
    likelyCause: `The connection did not work: ${reason}`,
    retryable: true,
    nextActions: ['Make sure the URL is correct and the server is up.', 'Retry one time.'],
    details: { url },
  });
}

async function readBody(res: Response, maxBytes: number): Promise<{ body: Buffer; truncated: boolean }> {
  if (!res.body) return { body: Buffer.alloc(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { body: Buffer.concat(chunks), truncated: false };
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      await reader.cancel().catch(() => undefined);
      return { body: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
}

/** An HTTP client that examines each redirect hop with the network guard, and that has a time limit and a size cap. */
export function createHttpClient(
  config: Pick<Config, 'allowPrivate' | 'fetchTimeoutMs' | 'maxBodyBytes'>,
  deps: HttpClientDeps = {},
): HttpClient {
  const doFetch = deps.fetch ?? fetch;
  const guard = { allowPrivate: config.allowPrivate, ...(deps.lookup ? { lookup: deps.lookup } : {}) };

  return {
    async get(rawUrl, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? config.fetchTimeoutMs;
      const maxBytes = opts.maxBytes ?? config.maxBodyBytes;
      const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
      const signal = AbortSignal.timeout(timeoutMs);
      const headers = {
        'user-agent': USER_AGENTS[opts.userAgent ?? 'default'],
        accept: opts.accept ?? DEFAULT_ACCEPT,
      };
      const redirects: RedirectHop[] = [];
      const first = (await assertUrlAllowed(rawUrl, guard)).href;
      let current = first;

      for (;;) {
        let res: Response;
        try {
          res = await doFetch(current, { redirect: 'manual', signal, headers });
        } catch (err) {
          throw fetchError(err, current, timeoutMs);
        }

        const location = res.headers.get('location');
        if (REDIRECT_STATUSES.has(res.status) && location) {
          await res.body?.cancel().catch(() => undefined);
          redirects.push({ url: current, status: res.status });
          if (redirects.length > maxRedirects) {
            throw new ToolError({
              code: 'TOO_MANY_REDIRECTS',
              message: `The request to ${first} went through more than ${maxRedirects} redirects.`,
              likelyCause: 'The site has a redirect loop or a very long redirect chain.',
              nextActions: ['Report the redirect chain in details.redirects to the user.'],
              details: { url: first, redirects: redirects.slice(0, 5) },
            });
          }
          let next: string;
          try {
            next = new URL(location, current).href;
          } catch {
            throw fetchError(
              new Error(`The Location header "${location}" is not a URL.`),
              current,
              timeoutMs,
            );
          }
          current = (await assertUrlAllowed(next, guard)).href;
          continue;
        }

        try {
          const { body, truncated } = await readBody(res, maxBytes);
          return {
            url: first,
            finalUrl: current,
            status: res.status,
            headers: res.headers,
            redirects,
            body,
            truncated,
            contentType: res.headers.get('content-type'),
          };
        } catch (err) {
          throw fetchError(err, current, timeoutMs);
        }
      }
    },
  };
}
