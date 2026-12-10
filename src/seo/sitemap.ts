import { gunzipSync } from 'node:zlib';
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

export type ParsedSitemap =
  | { kind: 'urlset'; urls: SitemapUrl[] }
  | { kind: 'index'; sitemaps: SitemapRef[] }
  | { kind: 'invalid'; reason: InvalidReason; detail: string };

/** The sitemap protocol limit for one file that is not compressed: 50 MiB. */
export const MAX_SITEMAP_BYTES = 52_428_800;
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

/** A body that the size cap cut has an open tag at the end. This keeps the complete entries before the cut. */
function repairCut(xml: string): string | null {
  const lastUrl = xml.lastIndexOf('</url>');
  const lastSitemap = xml.lastIndexOf('</sitemap>');
  if (lastUrl < 0 && lastSitemap < 0) return null;
  return lastUrl > lastSitemap
    ? `${xml.slice(0, lastUrl + '</url>'.length)}</urlset>`
    : `${xml.slice(0, lastSitemap + '</sitemap>'.length)}</sitemapindex>`;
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

  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(body) as Record<string, unknown>;
  } catch (err) {
    const repaired = repairCut(body);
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
    return { kind: 'urlset', urls };
  }
  if (rootName === 'sitemapindex') {
    const sitemaps: SitemapRef[] = [];
    for (const entry of entries(doc.sitemapindex, 'sitemap')) {
      const loc = text(entry.loc);
      if (loc === undefined) continue;
      const lastmod = text(entry.lastmod);
      sitemaps.push({ loc, ...(lastmod !== undefined ? { lastmod } : {}) });
    }
    return { kind: 'index', sitemaps };
  }
  if (rootName === undefined || rootName.toLowerCase() === 'html') {
    return invalid('not_xml', 'The response is not a sitemap document.');
  }
  return invalid(
    'unknown_root',
    `The root element is <${rootName.slice(0, 40)}>. A sitemap has <urlset> or <sitemapindex>.`,
  );
}

/** Unpacks a gzip file (`.xml.gz`). Throws when the data is damaged or larger than `maxBytes`. */
export function gunzipIfNeeded(body: Buffer, maxBytes: number = MAX_SITEMAP_BYTES): Buffer {
  if (body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b) {
    return gunzipSync(body, { maxOutputLength: maxBytes });
  }
  return body;
}
