import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { gunzipCapped, parseSitemap } from '../../src/seo/sitemap.js';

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

describe('parseSitemap on a very large file', () => {
  const entry = '<url><loc>https://www.example.com/a</loc></url>';

  it('reads the first 50,000 entries and says that it cut the file', () => {
    const parsed = parseSitemap(`<urlset>${entry.repeat(50_001)}</urlset>`);
    expect(parsed).toMatchObject({ kind: 'urlset', cut: 'entries' });
    if (parsed.kind === 'urlset') expect(parsed.urls).toHaveLength(50_000);
  });

  it('does not cut a file with 50,000 entries', () => {
    const parsed = parseSitemap(`<urlset>${entry.repeat(50_000)}</urlset>`);
    expect(parsed).not.toHaveProperty('cut');
    if (parsed.kind === 'urlset') expect(parsed.urls).toHaveLength(50_000);
  });

  it('cuts a sitemap index with a namespace prefix at the same limit', () => {
    const child = '<sm:sitemap><sm:loc>https://www.example.com/s.xml</sm:loc></sm:sitemap>';
    const parsed = parseSitemap(
      `<?xml version="1.0"?><sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">${child.repeat(50_010)}</sm:sitemapindex>`,
    );
    expect(parsed).toMatchObject({ kind: 'index', cut: 'entries' });
    if (parsed.kind === 'index') expect(parsed.sitemaps).toHaveLength(50_000);
  });

  it('cuts a file that has more than 1,000,000 tags', () => {
    const junk = '<x/>'.repeat(1_200_000);
    const parsed = parseSitemap(
      `<urlset>${entry}<url><loc>https://www.example.com/b</loc>${junk}</url></urlset>`,
    );
    expect(parsed).toMatchObject({ kind: 'urlset', cut: 'tags' });
    if (parsed.kind === 'urlset')
      expect(parsed.urls.map((url) => url.loc)).toEqual(['https://www.example.com/a']);
  });
});

describe('gunzipCapped', () => {
  it('unpacks a gzip body', async () => {
    const xml = fixture('urlset.xml');
    const out = await gunzipCapped(gzipSync(Buffer.from(xml)), 1_000_000);
    expect(out.body.toString('utf8')).toBe(xml);
    expect(out.truncated).toBe(false);
  });

  it('returns a plain body unchanged', async () => {
    const body = Buffer.from('<urlset></urlset>');
    const out = await gunzipCapped(body, 1000);
    expect(out.body).toBe(body);
    expect(out.truncated).toBe(false);
  });

  it('gives the first part when the unpacked body is larger than the cap', async () => {
    const packed = gzipSync(Buffer.alloc(3_000_000, 0x61));
    const out = await gunzipCapped(packed, 100_000);
    expect(out.truncated).toBe(true);
    expect(out.body.length).toBe(100_000);
  });

  it('gives the part that it can unpack when the gzip data is not complete', async () => {
    const xml = Array.from(
      { length: 20_000 },
      (_, i) => `<url><loc>https://www.example.com/${i}</loc></url>`,
    ).join('');
    const packed = gzipSync(Buffer.from(xml));
    const out = await gunzipCapped(packed.subarray(0, Math.floor(packed.length / 2)), 10_000_000);
    expect(out.truncated).toBe(true);
    expect(out.body.length).toBeGreaterThan(1000);
    expect(xml.startsWith(out.body.toString('utf8'))).toBe(true);
  });

  it('throws when the data after the gzip mark is not gzip', async () => {
    await expect(
      gunzipCapped(Buffer.from([0x1f, 0x8b, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 1000),
    ).rejects.toThrow();
  });
});
