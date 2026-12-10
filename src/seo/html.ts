import { scanHtml } from './html-scan.js';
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
  /** The first hreflang links. `hreflang_count` is the number of all of them. */
  hreflang: Array<{ lang: string; href: string }>;
  hreflang_count: number;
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
/** The parser keeps this many hreflang links for the checks. A tool shows fewer. */
const MAX_HREFLANG = 1000;
const MAX_SOCIAL_TAGS = 30;
const MAX_JSONLD_BLOCKS = 20;
const MAX_ALT_SAMPLES = 5;
/** A longer text of one title or one heading has no use: the output cuts it. */
const MAX_CAPTURE = 4000;
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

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

function relTokens(attrs: ReadonlyMap<string, string>): string[] {
  return (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** Counts words in text that comes in pieces. A word is a run with no white space that has a letter or a digit. */
class WordCounter {
  count = 0;
  private open = false;
  private counts = false;

  add(text: string): void {
    const parts = text.split(/\s+/);
    for (const [index, part] of parts.entries()) {
      if (index > 0) this.end();
      if (part === '') continue;
      this.open = true;
      if (!this.counts && WORD_CHARACTER.test(part)) this.counts = true;
    }
  }

  /** Ends the current word. A tag is a word boundary. */
  end(): void {
    if (this.open && this.counts) this.count += 1;
    this.open = false;
    this.counts = false;
  }
}

/** Collects the text of one element, up to a cap. */
class Capture {
  private parts: string[] = [];
  private size = 0;

  add(text: string): void {
    if (this.size >= MAX_CAPTURE) return;
    this.parts.push(text);
    this.size += text.length;
  }

  take(): string {
    const text = this.parts.join('');
    this.parts = [];
    this.size = 0;
    return text;
  }
}

/**
 * Reads the SEO signals of one HTML document. `pageUrl` is the final URL of the page.
 *
 * The function reads the document in one pass and makes no tree, so a hostile page cannot make it slow.
 * It ignores the content of `noscript` and `template` elements: that content is not in the page that a
 * browser shows.
 */
export function extractSignals(html: string, pageUrl: string): PageSignals {
  let pageHost = '';
  try {
    pageHost = new URL(pageUrl).hostname;
  } catch {
    pageHost = '';
  }

  let lang: string | null | undefined;
  let description: string | null | undefined;
  let viewport: string | null | undefined;
  const robots: string[] = [];
  const googlebot: string[] = [];
  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  let canonical: string | null | undefined;
  let canonicalCount = 0;
  const hreflang: PageSignals['hreflang'] = [];
  let hreflangCount = 0;
  const structuredData: PageSignals['structured_data'] = [];
  let imageCount = 0;
  let missingAlt = 0;
  const altSamples: string[] = [];
  const links = { internal: 0, external: 0, nofollow: 0 };
  const h1: string[] = [];
  let h2Count = 0;
  let title: string | null | undefined;
  let titleCount = 0;

  // The words of the full document, and the words after the body start tag.
  const allWords = new WordCounter();
  const bodyWords = new WordCounter();
  let inBody = false;

  let svgDepth = 0;
  let noscriptDepth = 0;
  let templateDepth = 0;
  /** The raw text element that is open: `script` or `style`. Its text is not page text. */
  let rawElement: 'script' | 'style' | null = null;
  let inTitle = false;
  let inFirstTitle = false;
  let inHeading = false;
  let jsonLdOpen = false;
  const capture = new Capture();
  const jsonLd: string[] = [];

  const endHeading = (): void => {
    if (!inHeading) return;
    inHeading = false;
    const text = clean(capture.take(), 200);
    if (text !== null && h1.length < MAX_H1) h1.push(text);
  };

  const readMeta = (attrs: ReadonlyMap<string, string>): void => {
    const name = (attrs.get('name') ?? '').toLowerCase();
    const content = clean(attrs.get('content'));
    // The first tag with a name gives the value, also when its content is empty.
    if (name === 'description' && description === undefined) description = content;
    if (name === 'viewport' && viewport === undefined) viewport = content;
    // Google obeys the most restrictive directive of all robots tags. Thus each tag counts.
    if (name === 'robots' && content !== null) robots.push(content);
    if (name === 'googlebot' && content !== null) googlebot.push(content);

    const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase();
    if (content === null) return;
    const target = key.startsWith('og:') ? openGraph : key.startsWith('twitter:') ? twitter : null;
    if (target && !Object.hasOwn(target, key) && Object.keys(target).length < MAX_SOCIAL_TAGS) {
      target[key] = content;
    }
  };

  const readLink = (attrs: ReadonlyMap<string, string>): void => {
    const rel = relTokens(attrs);
    const href = absolute(attrs.get('href'), pageUrl);
    if (rel.includes('canonical')) {
      canonicalCount += 1;
      if (canonical === undefined) canonical = href;
    }
    const code = attrs.get('hreflang')?.trim();
    if (code && href && rel.includes('alternate')) {
      hreflangCount += 1;
      if (hreflang.length < MAX_HREFLANG) hreflang.push({ lang: code, href });
    }
  };

  const readAnchor = (attrs: ReadonlyMap<string, string>): void => {
    const raw = attrs.get('href')?.trim();
    if (!raw || raw.startsWith('#')) return;
    const href = absolute(raw, pageUrl);
    if (!href || !/^https?:/i.test(href)) return;
    if (new URL(href).hostname === pageHost) links.internal += 1;
    else links.external += 1;
    if (relTokens(attrs).includes('nofollow')) links.nofollow += 1;
  };

  const readImage = (attrs: ReadonlyMap<string, string>): void => {
    imageCount += 1;
    if (attrs.has('alt')) return;
    missingAlt += 1;
    const src = absolute(attrs.get('src'), pageUrl);
    if (src !== null && altSamples.length < MAX_ALT_SAMPLES) altSamples.push(src);
  };

  scanHtml(html, {
    open(name, attrs, selfClosing) {
      allWords.end();
      bodyWords.end();
      if (name === 'noscript') {
        noscriptDepth += 1;
        return;
      }
      if (name === 'template') {
        templateDepth += 1;
        return;
      }
      if (noscriptDepth > 0 || templateDepth > 0) return;

      if (name === 'svg') {
        if (!selfClosing) svgDepth += 1;
        return;
      }
      if (HEADINGS.has(name)) endHeading();
      switch (name) {
        case 'html':
          if (lang === undefined) lang = clean(attrs.get('lang'), 35);
          break;
        case 'body':
          inBody = true;
          break;
        case 'meta':
          readMeta(attrs);
          break;
        case 'link':
          readLink(attrs);
          break;
        case 'a':
          readAnchor(attrs);
          break;
        case 'img':
          readImage(attrs);
          break;
        case 'title':
          if (svgDepth === 0 && !selfClosing) {
            titleCount += 1;
            inTitle = true;
            inFirstTitle = titleCount === 1;
          }
          break;
        case 'h1':
          if (h1.length < MAX_H1) inHeading = true;
          break;
        case 'h2':
          h2Count += 1;
          break;
        case 'script':
        case 'style':
          if (selfClosing) break;
          rawElement = name;
          jsonLdOpen =
            name === 'script' &&
            (attrs.get('type') ?? '').trim().toLowerCase() === 'application/ld+json' &&
            structuredData.length < MAX_JSONLD_BLOCKS;
          break;
        default:
          break;
      }
    },
    close(name) {
      allWords.end();
      bodyWords.end();
      if (name === 'noscript') {
        if (noscriptDepth > 0) noscriptDepth -= 1;
        return;
      }
      if (name === 'template') {
        if (templateDepth > 0) templateDepth -= 1;
        return;
      }
      if (noscriptDepth > 0 || templateDepth > 0) return;

      if (name === 'svg') {
        if (svgDepth > 0) svgDepth -= 1;
      } else if (name === 'title') {
        if (inFirstTitle) title = clean(capture.take());
        inTitle = false;
        inFirstTitle = false;
      } else if (name === 'h1') {
        endHeading();
      } else if (name === 'script' || name === 'style') {
        if (jsonLdOpen) structuredData.push(parseJsonLd(jsonLd.join('')));
        jsonLd.length = 0;
        jsonLdOpen = false;
        rawElement = null;
      }
    },
    text(text) {
      if (noscriptDepth > 0 || templateDepth > 0) return;
      if (rawElement !== null) {
        if (jsonLdOpen) jsonLd.push(text);
        return;
      }
      if (inFirstTitle) capture.add(text);
      else if (inHeading && !inTitle) capture.add(text);
      if (svgDepth > 0) return;
      allWords.add(text);
      if (inBody) bodyWords.add(text);
    },
  });

  // The document ended with an open element.
  if (inFirstTitle) title = clean(capture.take());
  endHeading();
  if (jsonLdOpen) structuredData.push(parseJsonLd(jsonLd.join('')));
  allWords.end();
  bodyWords.end();

  const robotsMeta = [...robots, ...googlebot].join(', ').toLowerCase();
  return {
    title: title ?? null,
    title_count: titleCount,
    meta_description: description ?? null,
    canonical: canonical ?? null,
    canonical_count: canonicalCount,
    robots_meta: robotsMeta || null,
    lang: lang ?? null,
    viewport: viewport ?? null,
    hreflang,
    hreflang_count: hreflangCount,
    h1,
    h2_count: h2Count,
    open_graph: openGraph,
    twitter,
    structured_data: structuredData,
    images: { total: imageCount, missing_alt: missingAlt, missing_alt_samples: altSamples },
    links,
    word_count: inBody ? bodyWords.count : allWords.count,
  };
}
