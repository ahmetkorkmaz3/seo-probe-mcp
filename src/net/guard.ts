import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ToolError } from '../errors/tool-error.js';

export type HostClass = 'public' | 'loopback' | 'private';

/** Resolves a host name to all of its addresses. A test supplies its own. */
export type LookupFn = (hostname: string) => Promise<string[]>;

export interface GuardOptions {
  allowPrivate: boolean;
  /**
   * False: refuse a loopback address also. The default is true. A caller sets false for a URL that a
   * public site gave: a redirect target, or a link in a sitemap.
   */
  allowLoopback?: boolean;
  lookup?: LookupFn;
}

export interface CheckedUrl {
  url: URL;
  /** True when each address of the host is a loopback address. */
  loopback: boolean;
}

const defaultLookup: LookupFn = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true });
  return records.map((record) => record.address);
};

function parseV4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function classifyV4(octets: number[]): HostClass {
  const [a = 0, b = 0, c = 0] = octets;
  if (a === 127) return 'loopback';
  if (a === 0 || a === 10) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // carrier-grade NAT
  if (a === 169 && b === 254) return 'private'; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 192 && b === 0 && c === 0) return 'private';
  if (a === 198 && (b === 18 || b === 19)) return 'private'; // benchmark range
  if (a >= 224) return 'private'; // multicast and reserved
  return 'public';
}

/** Expands an IPv6 address to 8 groups of 16 bits. */
function expandV6(ip: string): number[] | null {
  let text = ip;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseV4(tail);
    if (!v4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves[1] ? halves[1].split(':') : [];
  const gap = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (gap < 0) return null;
  const groups = [...head, ...Array<string>(gap).fill('0'), ...rest].map((group) =>
    Number.parseInt(group, 16),
  );
  return groups.length === 8 && groups.every((group) => group >= 0 && group <= 0xffff) ? groups : null;
}

function embeddedV4(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function classifyV6(groups: number[]): HostClass {
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0, g7 = 0] = groups;
  const leadingZeros = groups.slice(0, 5).every((group) => group === 0);
  if (leadingZeros && g5 === 0 && g6 === 0) {
    if (g7 === 1) return 'loopback';
    if (g7 === 0) return 'private'; // unspecified address
  }
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses carry an IPv4 address.
  if (leadingZeros && (g5 === 0xffff || g5 === 0)) return classifyV4(embeddedV4(g6, g7));
  // NAT64 (64:ff9b::/96). A DNS64 resolver gives this form for a public IPv4 host.
  if (g0 === 0x64 && g1 === 0xff9b) return classifyV4(embeddedV4(g6, g7));
  if ((g0 & 0xfe00) === 0xfc00) return 'private'; // unique local
  if ((g0 & 0xffc0) === 0xfe80) return 'private'; // link-local
  if ((g0 & 0xff00) === 0xff00) return 'private'; // multicast
  return 'public';
}

/** Says which network an IP address is on. Text that is not an IP address is `private`, so the guard refuses it. */
export function classifyAddress(ip: string): HostClass {
  const zone = ip.indexOf('%');
  const address = zone >= 0 ? ip.slice(0, zone) : ip;
  const family = isIP(address);
  if (family === 4) {
    const octets = parseV4(address);
    return octets ? classifyV4(octets) : 'private';
  }
  if (family === 6) {
    const groups = expandV6(address);
    return groups ? classifyV6(groups) : 'private';
  }
  return 'private';
}

function invalidUrl(raw: string, cause: string): ToolError {
  return new ToolError({
    code: 'INVALID_URL',
    message: `The server cannot use the URL "${raw.slice(0, 200)}".`,
    likelyCause: cause,
    nextActions: ['Give an absolute http or https URL, for example https://www.example.com/page.'],
  });
}

/**
 * Makes sure a tool can fetch this URL: http or https, no credentials, and no private network address
 * unless `allowPrivate` is on. A loopback address is open unless `allowLoopback` is false.
 *
 * Limit: the check and the request resolve the host name separately. This guard is a second line of
 * defense, not a sandbox.
 */
export async function checkUrl(raw: string, opts: GuardOptions): Promise<CheckedUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidUrl(raw, 'The text is not an absolute URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidUrl(raw, `The scheme "${url.protocol}" is not supported. Only http and https are.`);
  }
  if (url.username || url.password) {
    throw invalidUrl(raw, 'The URL carries a user name or a password.');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await (opts.lookup ?? defaultLookup)(host);
    } catch (err) {
      addresses = [];
      const reason = err instanceof Error ? err.message : String(err);
      throw new ToolError({
        code: 'FETCH_FAILED',
        message: `The DNS lookup for "${host}" failed.`,
        likelyCause: `The host name does not exist or the resolver did not answer: ${reason}`,
        retryable: true,
        nextActions: ['Make sure the host name is correct.', 'Retry one time.'],
        details: { url: url.href },
      });
    }
  }

  if (!opts.allowPrivate) {
    const blocked = addresses.find((address) => classifyAddress(address) === 'private');
    if (blocked !== undefined) {
      throw new ToolError({
        code: 'HOST_NOT_ALLOWED',
        message: `The host "${host}" is on a private network address (${blocked}).`,
        likelyCause:
          'The server refuses private network addresses unless SEO_PROBE_ALLOW_PRIVATE=1 is set. Only loopback addresses are open.',
        nextActions: [
          'Use a public URL.',
          'If the user wants this host, ask the user to set SEO_PROBE_ALLOW_PRIVATE=1 in the MCP server environment.',
        ],
        details: { url: url.href },
      });
    }
    const local =
      opts.allowLoopback === false
        ? addresses.find((address) => classifyAddress(address) === 'loopback')
        : undefined;
    if (local !== undefined) {
      throw new ToolError({
        code: 'HOST_NOT_ALLOWED',
        message: `The host "${host}" is on a loopback address (${local}).`,
        likelyCause:
          'A public site sent the tool to an address on this machine, with a redirect or with a link. The server opens a loopback address only for a call that starts with a loopback URL.',
        nextActions: [
          'Tell the user about this redirect or link. It can be an attack on a local service.',
          'If the user wants this page, call the tool with the loopback URL itself.',
        ],
        details: { url: url.href },
      });
    }
  }
  return {
    url,
    loopback: addresses.length > 0 && addresses.every((address) => classifyAddress(address) === 'loopback'),
  };
}

/** The same check as `checkUrl`. Gives only the URL. */
export async function assertUrlAllowed(raw: string, opts: GuardOptions): Promise<URL> {
  return (await checkUrl(raw, opts)).url;
}
