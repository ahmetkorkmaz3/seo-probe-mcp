import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeBody, extractSignals } from '../../src/seo/html.js';
import { judgeIndexability } from '../../src/seo/indexability.js';
import { pageIssues } from '../../src/seo/issues.js';

const fixture = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, '../fixtures/html', name), 'utf8');

/** Encodes text in windows-1254 for the Turkish letters this test uses. */
function windows1254(text: string): Buffer {
  const map: Record<string, number> = {
    Ş: 0xde,
    ş: 0xfe,
    İ: 0xdd,
    ı: 0xfd,
    Ğ: 0xd0,
    ğ: 0xf0,
    Ç: 0xc7,
    ç: 0xe7,
  };
  return Buffer.from(Array.from(text, (ch) => map[ch] ?? ch.charCodeAt(0)));
}

describe('decodeBody', () => {
  const turkish = '<title>Şık Halı Çeşitleri ığİ</title>';

  it('uses the charset of the Content-Type header', () => {
    expect(decodeBody(windows1254(turkish), 'text/html; charset=windows-1254')).toBe(turkish);
  });

  it('uses the charset of a meta tag when the header has none', () => {
    const html = `<meta charset="windows-1254">${turkish}`;
    expect(decodeBody(windows1254(html), 'text/html')).toBe(html);
    const legacy = `<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-9">${turkish}`;
    expect(decodeBody(windows1254(legacy), null)).toBe(legacy);
  });

  it('reads UTF-8 by default and removes a byte-order mark', () => {
    expect(decodeBody(Buffer.from(turkish, 'utf8'), 'text/html')).toBe(turkish);
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(turkish, 'utf8')]);
    expect(decodeBody(withBom, null)).toBe(turkish);
  });

  it('falls back to UTF-8 for an unknown charset label', () => {
    expect(decodeBody(Buffer.from('abc', 'utf8'), 'text/html; charset=klingon-9')).toBe('abc');
  });
});

describe('extractSignals on a complete page', () => {
  const signals = extractSignals(fixture('complete.html'), 'https://www.example.com/urun/kirmizi-hali');

  it('reads the title and the meta description with decoded entities', () => {
    expect(signals.title).toBe('Kırmızı Halı 160x230 & Kaymaz Taban | Örnek Mağaza');
    expect(signals.title_count).toBe(1);
    expect(signals.meta_description).toBe(
      'Kırmızı halı 160x230 cm. Kaymaz taban, makinede yıkanabilir. Ücretsiz kargo & 14 gün iade.',
    );
  });

  it('makes the canonical URL absolute', () => {
    expect(signals.canonical).toBe('https://www.example.com/urun/kirmizi-hali');
    expect(signals.canonical_count).toBe(1);
  });

  it('reads the robots meta, the language and the viewport', () => {
    expect(signals.robots_meta).toBe('index, follow, max-image-preview:large');
    expect(signals.lang).toBe('tr');
    expect(signals.viewport).toBe('width=device-width, initial-scale=1');
  });

  it('lists the hreflang links', () => {
    expect(signals.hreflang).toEqual([
      { lang: 'tr', href: 'https://www.example.com/urun/kirmizi-hali' },
      { lang: 'en', href: 'https://www.example.com/en/product/red-rug' },
      { lang: 'x-default', href: 'https://www.example.com/urun/kirmizi-hali' },
    ]);
  });

  it('reads the headings and ignores a title inside an svg', () => {
    expect(signals.h1).toEqual(['Kırmızı Halı 160x230']);
    expect(signals.h2_count).toBe(2);
  });

  it('reads the Open Graph and Twitter tags', () => {
    expect(signals.open_graph).toEqual({
      'og:title': 'Kırmızı Halı 160x230',
      'og:type': 'product',
      'og:image': 'https://cdn.example.com/hali.jpg',
      'og:url': 'https://www.example.com/urun/kirmizi-hali',
    });
    expect(signals.twitter).toEqual({ 'twitter:card': 'summary_large_image' });
  });

  it('lists the top-level JSON-LD types, the @graph members included', () => {
    expect(signals.structured_data).toEqual([
      { types: ['Product', 'BreadcrumbList'], valid_json: true },
      { types: ['Organization', 'Store'], valid_json: true },
    ]);
  });

  it('counts images, links and words', () => {
    expect(signals.images).toEqual({ total: 2, missing_alt: 0, missing_alt_samples: [] });
    expect(signals.links).toEqual({ internal: 2, external: 1, nofollow: 2 });
    expect(signals.word_count).toBe(18);
  });

  it('gives no error and no warning', () => {
    const indexability = judgeIndexability({
      status: 200,
      robotsMeta: signals.robots_meta,
      xRobotsTag: null,
      canonical: signals.canonical,
      finalUrl: 'https://www.example.com/urun/kirmizi-hali',
      robotsAllowed: true,
    });
    const issues = pageIssues(signals, {
      indexability,
      finalUrl: 'https://www.example.com/urun/kirmizi-hali',
    });
    expect(issues.filter((issue) => issue.severity !== 'info')).toEqual([]);
  });
});

describe('extractSignals on a page with faults', () => {
  const pageUrl = 'https://www.example.com/kampanya';
  const signals = extractSignals(fixture('faulty.html'), pageUrl);

  it('reports the absent tags as null', () => {
    expect(signals.title).toBeNull();
    expect(signals.title_count).toBe(0);
    expect(signals.meta_description).toBeNull();
    expect(signals.lang).toBeNull();
    expect(signals.viewport).toBeNull();
  });

  it('keeps the first canonical and counts all of them', () => {
    expect(signals.canonical).toBe('https://www.example.com/baska-sayfa');
    expect(signals.canonical_count).toBe(2);
  });

  it('joins the robots and googlebot meta tags in lower case', () => {
    expect(signals.robots_meta).toBe('noindex, nofollow, nosnippet');
  });

  it('reports JSON-LD that does not parse', () => {
    expect(signals.structured_data).toHaveLength(1);
    expect(signals.structured_data[0]?.valid_json).toBe(false);
    expect(signals.structured_data[0]?.types).toEqual([]);
    expect(signals.structured_data[0]?.error).toBeTypeOf('string');
  });

  it('counts an image without an alt attribute and gives absolute samples', () => {
    expect(signals.images).toEqual({
      total: 3,
      missing_alt: 2,
      missing_alt_samples: ['https://www.example.com/a.jpg', 'https://www.example.com/b.jpg'],
    });
    expect(signals.h1).toEqual(['Birinci', 'İkinci']);
  });

  it('gives an issue code for each fault', () => {
    const indexability = judgeIndexability({
      status: 200,
      robotsMeta: signals.robots_meta,
      xRobotsTag: null,
      canonical: signals.canonical,
      finalUrl: pageUrl,
      robotsAllowed: true,
    });
    const codes = pageIssues(signals, { indexability, finalUrl: pageUrl }).map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'noindex_meta',
        'canonical_elsewhere',
        'title_missing',
        'meta_description_missing',
        'h1_multiple',
        'canonical_multiple',
        'lang_missing',
        'viewport_missing',
        'hreflang_no_self',
        'structured_data_invalid_json',
        'images_missing_alt',
      ]),
    );
  });
});

describe('extractSignals on unusual input', () => {
  it('does not throw on an empty document', () => {
    const signals = extractSignals('', 'https://www.example.com/');
    expect(signals.title).toBeNull();
    expect(signals.word_count).toBe(0);
  });

  it('skips a canonical href that is not a URL', () => {
    const signals = extractSignals('<link rel="canonical" href="http://[bad">', 'https://www.example.com/');
    expect(signals.canonical).toBeNull();
    expect(signals.canonical_count).toBe(1);
  });

  it('caps long lists', () => {
    const many = Array.from({ length: 30 }, (_, i) => `<h1>Baslik ${i}</h1>`).join('');
    expect(extractSignals(many, 'https://www.example.com/').h1).toHaveLength(10);
  });
});

describe('extractSignals on hostile input', () => {
  const HOME = 'https://www.example.com/';

  it.each([
    ['40,000 open tags that never close', '<div>'.repeat(40_000)],
    ['30,000 links that never close', '<a href="/x">'.repeat(30_000)],
    ['60,000 comments that never end', '<!--'.repeat(60_000)],
  ])('reads %s in less than 1 second', (_name, html) => {
    const started = performance.now();
    extractSignals(html, HOME);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reads 5 MB of open tags that never close in less than 3 seconds', () => {
    const started = performance.now();
    const signals = extractSignals(`<title>Derin</title><body>${'<div>'.repeat(1_000_000)}son kelime`, HOME);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(signals.title).toBe('Derin');
    expect(signals.word_count).toBe(2);
  });

  it('joins each robots meta tag, so a noindex in a second tag counts', () => {
    const html =
      '<meta name="robots" content="index, follow"><meta name="ROBOTS" content="NOINDEX">' +
      '<meta name="googlebot" content="nosnippet"><meta name="googlebot" content="none">';
    const signals = extractSignals(html, HOME);
    expect(signals.robots_meta).toBe('index, follow, noindex, nosnippet, none');
    expect(
      judgeIndexability({
        status: 200,
        robotsMeta: signals.robots_meta,
        xRobotsTag: null,
        canonical: null,
        finalUrl: HOME,
        robotsAllowed: true,
      }).reasons,
    ).toEqual(['noindex_meta']);
  });

  it('counts all hreflang links and uses the links after the first 100 for the checks', () => {
    const links = Array.from(
      { length: 120 },
      (_, i) => `<link rel="alternate" hreflang="en-x${i}" href="https://www.example.com/l${i}">`,
    );
    links.push(
      '<link rel="alternate" hreflang="tr" href="https://www.example.com/">',
      '<link rel="alternate" hreflang="x-default" href="https://www.example.com/">',
    );
    const signals = extractSignals(`<title>t</title>${links.join('')}`, HOME);
    expect(signals.hreflang_count).toBe(122);
    const codes = pageIssues(signals, {
      indexability: { indexable: true, reasons: [] },
      finalUrl: HOME,
    }).map((issue) => issue.code);
    expect(codes).not.toContain('hreflang_no_self');
    expect(codes).not.toContain('hreflang_no_x_default');
  });

  it('reads a percent escape in lower case as the same URL in the hreflang self check', () => {
    const signals = extractSignals(
      '<link rel="alternate" hreflang="tr" href="https://www.example.com/%c3%a7ay">',
      'https://www.example.com/%C3%A7ay',
    );
    const codes = pageIssues(signals, {
      indexability: { indexable: true, reasons: [] },
      finalUrl: 'https://www.example.com/%C3%A7ay',
    }).map((issue) => issue.code);
    expect(codes).not.toContain('hreflang_no_self');
  });

  it('reads the text of a heading that has no end tag', () => {
    const signals = extractSignals('<body><h1>Bir <b>iki</b><h1>Uc <i>metin</i>', HOME);
    expect(signals.h1).toEqual(['Bir iki', 'Uc metin']);
  });

  it('does not count the words of script, style, noscript, svg and template elements', () => {
    const html =
      '<body><p>bir iki</p><script>var x = "uc dort";</script><style>p { color: red }</style>' +
      '<noscript>bes alti</noscript><svg><text>yedi</text></svg><template><p>sekiz</p></template><p>dokuz</p></body>';
    expect(extractSignals(html, HOME).word_count).toBe(3);
  });
});
