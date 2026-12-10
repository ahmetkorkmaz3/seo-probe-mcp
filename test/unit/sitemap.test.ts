import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { gunzipIfNeeded, parseSitemap } from '../../src/seo/sitemap.js';

const fixture = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, '../fixtures/sitemaps', name), 'utf8');

describe('parseSitemap', () => {
  it('reads a URL set with lastmod, hreflang links and images', () => {
    expect(parseSitemap(fixture('urlset.xml'))).toEqual({
      kind: 'urlset',
      urls: [
        { loc: 'https://www.example.com/', lastmod: '2026-12-01', alternates: 2, images: 0 },
        {
          loc: 'https://www.example.com/urun?renk=kirmizi&boy=160',
          lastmod: '2026-11-15T10:30:00+03:00',
          alternates: 0,
          images: 1,
        },
        { loc: 'https://www.example.com/iletisim', alternates: 0, images: 0 },
      ],
    });
  });

  it('reads a sitemap index', () => {
    expect(parseSitemap(fixture('index.xml'))).toEqual({
      kind: 'index',
      sitemaps: [
        { loc: 'https://www.example.com/sitemap_products_1.xml', lastmod: '2026-12-09T00:00:00Z' },
        { loc: 'https://www.example.com/sitemap_pages_1.xml' },
      ],
    });
  });

  it('reads a file with one URL', () => {
    const xml = '<urlset><url><loc>https://www.example.com/tek</loc></url></urlset>';
    expect(parseSitemap(xml)).toEqual({
      kind: 'urlset',
      urls: [{ loc: 'https://www.example.com/tek', alternates: 0, images: 0 }],
    });
  });

  it('reads a URL set with no URL', () => {
    expect(parseSitemap('<?xml version="1.0"?><urlset></urlset>')).toEqual({ kind: 'urlset', urls: [] });
  });

  it('reads a loc inside CDATA', () => {
    const xml = '<urlset><url><loc><![CDATA[https://www.example.com/a?b=1&c=2]]></loc></url></urlset>';
    expect(parseSitemap(xml)).toMatchObject({ urls: [{ loc: 'https://www.example.com/a?b=1&c=2' }] });
  });

  it('reads a plain text sitemap', () => {
    const text = 'https://www.example.com/a\nhttps://www.example.com/b\n\n';
    expect(parseSitemap(text)).toEqual({
      kind: 'urlset',
      urls: [
        { loc: 'https://www.example.com/a', alternates: 0, images: 0 },
        { loc: 'https://www.example.com/b', alternates: 0, images: 0 },
      ],
    });
  });

  it('keeps the complete entries of a file that was cut', () => {
    const cut = fixture('urlset.xml').split('<lastmod>2026-11-15')[0] ?? '';
    const parsed = parseSitemap(cut);
    expect(parsed.kind).toBe('urlset');
    expect(parsed.kind === 'urlset' && parsed.urls[0]?.loc).toBe('https://www.example.com/');
  });

  it('keeps the complete entries of a file that was cut inside a tag', () => {
    const cut = `${fixture('urlset.xml').split('<image:image>')[0] ?? ''}<image:im`;
    expect(parseSitemap(cut)).toEqual({
      kind: 'urlset',
      urls: [{ loc: 'https://www.example.com/', lastmod: '2026-12-01', alternates: 2, images: 0 }],
    });
  });

  it('keeps the complete entries of a sitemap index that was cut inside a tag', () => {
    const cut = `${fixture('index.xml').split('<sitemap><loc>https://www.example.com/sitemap_pages')[0] ?? ''}<sitemap><lo`;
    expect(parseSitemap(cut)).toEqual({
      kind: 'index',
      sitemaps: [{ loc: 'https://www.example.com/sitemap_products_1.xml', lastmod: '2026-12-09T00:00:00Z' }],
    });
  });

  it('reports an HTML page as not_xml', () => {
    expect(parseSitemap(fixture('error.html'))).toMatchObject({ kind: 'invalid', reason: 'not_xml' });
  });

  it('reports text that is not XML and not a URL list as not_xml', () => {
    expect(parseSitemap('Service unavailable')).toMatchObject({ kind: 'invalid', reason: 'not_xml' });
  });

  it('reports a different XML document as unknown_root', () => {
    const rss = '<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title></channel></rss>';
    expect(parseSitemap(rss)).toMatchObject({ kind: 'invalid', reason: 'unknown_root' });
  });

  it('reports empty text as empty', () => {
    expect(parseSitemap('  \n')).toMatchObject({ kind: 'invalid', reason: 'empty' });
  });

  it('refuses a file that declares XML entities', () => {
    const bomb =
      '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><urlset><url><loc>https://x.test/&b;</loc></url></urlset>';
    expect(parseSitemap(bomb)).toMatchObject({ kind: 'invalid', reason: 'not_xml' });
  });
});

describe('gunzipIfNeeded', () => {
  it('unpacks a gzip body', () => {
    const xml = fixture('urlset.xml');
    expect(gunzipIfNeeded(gzipSync(Buffer.from(xml))).toString('utf8')).toBe(xml);
  });

  it('returns a plain body unchanged', () => {
    const body = Buffer.from('<urlset></urlset>');
    expect(gunzipIfNeeded(body)).toBe(body);
  });

  it('throws when the unpacked body is larger than the limit', () => {
    const packed = gzipSync(Buffer.alloc(200_000, 0x61));
    expect(() => gunzipIfNeeded(packed, 10_000)).toThrow();
  });
});
