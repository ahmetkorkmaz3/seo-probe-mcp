import { type HTMLElement, type Node, parse } from 'node-html-parser';
import { type JsonLdBlock, parseJsonLd } from './jsonld.js';

export interface PageSignals {
  title: string | null;
  title_count: number;
  meta_description: string | null;
  /** The first canonical link, as an absolute URL. */
  canonical: string | null;
  canonical_count: number;
  /** The content of the `robots` and `googlebot` meta tags, joined, in lower case. */
  robots_meta: string | null;
  lang: string | null;
  viewport: string | null;
  hreflang: Array<{ lang: string; href: string }>;
  h1: string[];
  h2_count: number;
  open_graph: Record<string, string>;
  twitter: Record<string, string>;
  structured_data: JsonLdBlock[];
  images: { total: number; missing_alt: number; missing_alt_samples: string[] };
  links: { internal: number; external: number; nofollow: number };
  word_count: number;
}

const MAX_TEXT = 500;
const MAX_H1 = 10;
const MAX_HREFLANG = 100;
const MAX_SOCIAL_TAGS = 30;
const MAX_JSONLD_BLOCKS = 20;
const MAX_ALT_SAMPLES = 5;
const TEXT_NODE = 3;

function charsetOf(value: string | null): string | null {
  return value?.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ?? null;
}

function sniffMetaCharset(body: Buffer): string | null {
  const head = body.subarray(0, 2048).toString('latin1');
  return head.match(/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ?? null;
}

/** Decodes a response body. Order: the Content-Type header, a meta tag in the first 2048 bytes, then UTF-8. */
export function decodeBody(body: Buffer, contentType: string | null): string {
  const label = charsetOf(contentType) ?? sniffMetaCharset(body) ?? 'utf-8';
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(body);
}

function clean(text: string | null | undefined, max = MAX_TEXT): string | null {
  const collapsed = text?.replace(/\s+/g, ' ').trim();
  return collapsed ? collapsed.slice(0, max) : null;
}

function absolute(href: string | null | undefined, base: string): string | null {
  const trimmed = href?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return null;
  }
}

function relTokens(el: HTMLElement): string[] {
  return (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

function collectText(node: Node, out: string[]): void {
  if (node.nodeType === TEXT_NODE) {
    out.push(node.text);
    return;
  }
  for (const child of node.childNodes) collectText(child, out);
}

function countWords(root: HTMLElement): number {
  const body = root.querySelector('body') ?? root;
  for (const el of body.querySelectorAll('script, style, noscript, svg, template')) el.remove();
  const parts: string[] = [];
  collectText(body, parts);
  return parts
    .join(' ')
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** Reads the SEO signals of one HTML document. `pageUrl` is the final URL of the page. */
export function extractSignals(html: string, pageUrl: string): PageSignals {
  const root = parse(html, {
    comment: false,
    blockTextElements: { script: true, style: true, noscript: true },
  });
  const metas = root.querySelectorAll('meta');
  const metaContent = (name: string): string | null => {
    const tag = metas.find((meta) => (meta.getAttribute('name') ?? '').toLowerCase() === name);
    return clean(tag?.getAttribute('content'));
  };

  const titles = root.querySelectorAll('title').filter((title) => !title.closest('svg'));

  const links = root.querySelectorAll('link');
  const canonicals = links.filter((link) => relTokens(link).includes('canonical'));
  const hreflang: PageSignals['hreflang'] = [];
  for (const link of links) {
    const lang = link.getAttribute('hreflang')?.trim();
    const href = absolute(link.getAttribute('href'), pageUrl);
    if (lang && href && relTokens(link).includes('alternate') && hreflang.length < MAX_HREFLANG) {
      hreflang.push({ lang, href });
    }
  }

  const robots = [metaContent('robots'), metaContent('googlebot')]
    .filter((value): value is string => value !== null)
    .join(', ')
    .toLowerCase();

  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  for (const meta of metas) {
    const key = (meta.getAttribute('property') ?? meta.getAttribute('name') ?? '').toLowerCase();
    const content = clean(meta.getAttribute('content'));
    if (!content) continue;
    const target = key.startsWith('og:') ? openGraph : key.startsWith('twitter:') ? twitter : null;
    if (target && !(key in target) && Object.keys(target).length < MAX_SOCIAL_TAGS) target[key] = content;
  }

  const structuredData = root
    .querySelectorAll('script')
    .filter((script) => (script.getAttribute('type') ?? '').trim().toLowerCase() === 'application/ld+json')
    .slice(0, MAX_JSONLD_BLOCKS)
    .map((script) => parseJsonLd(script.rawText));

  const images = root.querySelectorAll('img');
  const withoutAlt = images.filter((img) => img.getAttribute('alt') === undefined);
  const altSamples = withoutAlt
    .map((img) => absolute(img.getAttribute('src'), pageUrl))
    .filter((src): src is string => src !== null)
    .slice(0, MAX_ALT_SAMPLES);

  let pageHost = '';
  try {
    pageHost = new URL(pageUrl).hostname;
  } catch {
    pageHost = '';
  }
  const linkCounts = { internal: 0, external: 0, nofollow: 0 };
  for (const anchor of root.querySelectorAll('a')) {
    const raw = anchor.getAttribute('href')?.trim();
    if (!raw || raw.startsWith('#')) continue;
    const href = absolute(raw, pageUrl);
    if (!href || !/^https?:/i.test(href)) continue;
    if (new URL(href).hostname === pageHost) linkCounts.internal += 1;
    else linkCounts.external += 1;
    if (relTokens(anchor).includes('nofollow')) linkCounts.nofollow += 1;
  }

  const h1 = root
    .querySelectorAll('h1')
    .map((heading) => clean(heading.text, 200))
    .filter((text): text is string => text !== null)
    .slice(0, MAX_H1);
  const h2Count = root.querySelectorAll('h2').length;

  return {
    title: clean(titles[0]?.text),
    title_count: titles.length,
    meta_description: metaContent('description'),
    canonical: absolute(canonicals[0]?.getAttribute('href'), pageUrl),
    canonical_count: canonicals.length,
    robots_meta: robots || null,
    lang: clean(root.querySelector('html')?.getAttribute('lang'), 35),
    viewport: metaContent('viewport'),
    hreflang,
    h1,
    h2_count: h2Count,
    open_graph: openGraph,
    twitter,
    structured_data: structuredData,
    images: { total: images.length, missing_alt: withoutAlt.length, missing_alt_samples: altSamples },
    links: linkCounts,
    // Last: the word count removes script and style elements from the tree.
    word_count: countWords(root),
  };
}
