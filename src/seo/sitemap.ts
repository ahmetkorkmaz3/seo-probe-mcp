import { createGunzip } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';

export interface SitemapUrl {
  loc: string;
  lastmod?: string;
  /** The number of `xhtml:link` entries (hreflang alternates). */
  alternates: number;
  /** The number of `image:image` entries. */
  images: number;
}

export interface SitemapRef {
  loc: string;
  lastmod?: string;
}

export type InvalidReason = 'empty' | 'not_xml' | 'unknown_root';

/** Why the parser read only the first part of a file: it has more entries, or more tags, than the limit. */
export type CutReason = 'entries' | 'tags';

export type ParsedSitemap =
  | { kind: 'urlset'; urls: SitemapUrl[]; cut?: CutReason }
  | { kind: 'index'; sitemaps: SitemapRef[]; cut?: CutReason }
  | { kind: 'invalid'; reason: InvalidReason; detail: string };

/** The sitemap protocol limit for one file. The parser reads no more entries than this. */
export const MAX_SITEMAP_ENTRIES = 50_000;
/** The parser reads no more tags than this. A file inside the protocol limits has fewer. */
const MAX_TAGS = 1_000_000;
const CLOSE_ENTRY = /<\/(?:[\w.-]+:)?(?:url|sitemap)\s*>/g;
const OPEN_ENTRY = /<(?:[\w.-]+:)?(?:url|sitemap)[\s>]/g;
const ROOT_TAG = /<([A-Za-z_][\w.:-]*)/;
const BYTE_ORDER_MARK = 0xfeff;
const ARRAY_TAGS = new Set(['url', 'sitemap', 'link', 'image']);

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});

function invalid(reason: InvalidReason, detail: string): ParsedSitemap {
  return { kind: 'invalid', reason, detail };
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function entries(parent: unknown, tag: string): Array<Record<string, unknown>> {
  if (parent === null || typeof parent !== 'object') return [];
  const list = (parent as Record<string, unknown>)[tag];
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object');
}

interface EntryScan {
  /** The index after the last complete entry that is inside the limits. -1 when there is none. */
  lastComplete: number;
  /** Set when the file has more entries or more tags than the limits. */
  over: CutReason | null;
}

/**
 * Finds the complete entries of a file before the XML parser makes a tree of it. The parser needs about
 * 500 bytes of memory for each tag, so a small gzip file can need gigabytes. Each scan here is linear.
 */
function scanEntries(xml: string): EntryScan {
  let end = xml.length;
  let over: CutReason | null = null;
  let tags = 0;
  for (let at = xml.indexOf('<'); at >= 0; at = xml.indexOf('<', at + 1)) {
    tags += 1;
    if (tags > MAX_TAGS) {
      end = at;
      over = 'tags';
      break;
    }
  }

  let entries = 0;
  let lastComplete = -1;
  CLOSE_ENTRY.lastIndex = 0;
  for (let match = CLOSE_ENTRY.exec(xml); match !== null; match = CLOSE_ENTRY.exec(xml)) {
    if (match.index >= end) break;
    entries += 1;
    lastComplete = CLOSE_ENTRY.lastIndex;
    if (entries === MAX_SITEMAP_ENTRIES) {
      OPEN_ENTRY.lastIndex = lastComplete;
      const next = OPEN_ENTRY.exec(xml);
      if (next !== null && next.index < end) over = 'entries';
      break;
    }
  }
  return { lastComplete, over };
}

/** The complete entries of a file, with the end tag of the root element after them. */
function closeAfterEntries(xml: string, scan: EntryScan): string | null {
  const root = ROOT_TAG.exec(xml)?.[1];
  if (scan.lastComplete < 0 || root === undefined) return null;
  return `${xml.slice(0, scan.lastComplete)}</${root}>`;
}

function parseTextSitemap(body: string): ParsedSitemap {
  const lines = body
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const allUrls = lines.every((line) => /^https?:\/\/\S+$/i.test(line));
  if (!allUrls) return invalid('not_xml', 'The response is not XML and not a list of URLs.');
  return { kind: 'urlset', urls: lines.map((loc) => ({ loc, alternates: 0, images: 0 })) };
}

/** Parses a sitemap file: a URL set, a sitemap index, or a plain text list of URLs. It never throws. */
export function parseSitemap(input: string): ParsedSitemap {
  const body = (input.charCodeAt(0) === BYTE_ORDER_MARK ? input.slice(1) : input).trim();
  if (!body) return invalid('empty', 'The file is empty.');
  if (!body.startsWith('<')) return parseTextSitemap(body);
  if (/<!ENTITY/i.test(body)) {
    return invalid('not_xml', 'The file declares XML entities. The server does not parse such a file.');
  }
  if (/^<!doctype\s+html|^<html[\s>]/i.test(body)) {
    return invalid('not_xml', 'The response is an HTML page, not a sitemap.');
  }

  const scan = scanEntries(body);
  let source = body;
  if (scan.over !== null) {
    const limited = closeAfterEntries(body, scan);
    if (limited === null) {
      return invalid(
        'not_xml',
        'The file is larger than the limits of the parser and has no complete entry.',
      );
    }
    source = limited;
  }
  const cut = scan.over !== null ? { cut: scan.over } : {};

  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(source) as Record<string, unknown>;
  } catch (err) {
    // A body that the size cap cut has an open tag at the end. This keeps the complete entries before it.
    const repaired = scan.over === null ? closeAfterEntries(body, scan) : null;
    const reason = err instanceof Error ? err.message.slice(0, 120) : 'The XML does not parse.';
    if (repaired === null) return invalid('not_xml', reason);
    try {
      doc = parser.parse(repaired) as Record<string, unknown>;
    } catch {
      return invalid('not_xml', reason);
    }
  }

  const rootName = Object.keys(doc).find((key) => !key.startsWith('?'));
  if (rootName === 'urlset') {
    const urls: SitemapUrl[] = [];
    for (const entry of entries(doc.urlset, 'url')) {
      const loc = text(entry.loc);
      if (loc === undefined) continue;
      const lastmod = text(entry.lastmod);
      urls.push({
        loc,
        ...(lastmod !== undefined ? { lastmod } : {}),
        alternates: count(entry.link),
        images: count(entry.image),
      });
    }
    return { kind: 'urlset', urls, ...cut };
  }
  if (rootName === 'sitemapindex') {
    const sitemaps: SitemapRef[] = [];
    for (const entry of entries(doc.sitemapindex, 'sitemap')) {
      const loc = text(entry.loc);
      if (loc === undefined) continue;
      const lastmod = text(entry.lastmod);
      sitemaps.push({ loc, ...(lastmod !== undefined ? { lastmod } : {}) });
    }
    return { kind: 'index', sitemaps, ...cut };
  }
  if (rootName === undefined || rootName.toLowerCase() === 'html') {
    return invalid('not_xml', 'The response is not a sitemap document.');
  }
  return invalid(
    'unknown_root',
    `The root element is <${rootName.slice(0, 40)}>. A sitemap has <urlset> or <sitemapindex>.`,
  );
}

/**
 * Unpacks a gzip file (`.xml.gz`) and stops at `maxBytes`. A body that is not gzip passes unchanged.
 * A file that is larger than the cap, or that the transfer cut, gives its first part with `truncated` set.
 * The function throws when no data unpacks.
 */
export function gunzipCapped(body: Buffer, maxBytes: number): Promise<{ body: Buffer; truncated: boolean }> {
  if (!(body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b)) {
    return Promise.resolve({ body, truncated: false });
  }
  return new Promise((resolve, reject) => {
    const gunzip = createGunzip();
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (truncated: boolean): void => {
      if (done) return;
      done = true;
      gunzip.destroy();
      resolve({ body: Buffer.concat(chunks), truncated });
    };
    gunzip.on('data', (chunk: Buffer) => {
      if (done) return;
      if (size + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - size));
        finish(true);
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    gunzip.on('end', () => finish(false));
    gunzip.on('error', (err) => {
      if (done) return;
      if (size > 0) {
        finish(true);
        return;
      }
      done = true;
      reject(err);
    });
    gunzip.end(body);
  });
}
