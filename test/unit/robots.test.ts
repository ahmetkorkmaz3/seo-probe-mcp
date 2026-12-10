import { describe, expect, it } from 'vitest';
import { parseRobots, testRobots } from '../../src/seo/robots.js';

const FILE = `# Example file
User-agent: *
Disallow: /private/
Allow: /private/public-page.html
Disallow: /*.pdf$
Disallow: /search
Crawl-delay: 10

User-agent: Googlebot
User-agent: Bingbot
Disallow: /no-google/
Allow: /

User-agent: ClaudeBot
Disallow: /

Sitemap: https://www.example.com/sitemap.xml
sitemap: https://www.example.com/sitemap-blog.xml
`;

describe('parseRobots', () => {
  const file = parseRobots(FILE);

  it('reads the groups with their user agents, rules and line numbers', () => {
    expect(file.groups).toHaveLength(3);
    expect(file.groups[0]).toEqual({
      user_agents: ['*'],
      rules: [
        { type: 'disallow', path: '/private/', line: 3 },
        { type: 'allow', path: '/private/public-page.html', line: 4 },
        { type: 'disallow', path: '/*.pdf$', line: 5 },
        { type: 'disallow', path: '/search', line: 6 },
      ],
      crawl_delay: 10,
    });
    expect(file.groups[1]?.user_agents).toEqual(['Googlebot', 'Bingbot']);
    expect(file.groups[2]?.user_agents).toEqual(['ClaudeBot']);
  });

  it('reads the sitemap lines in any letter case', () => {
    expect(file.sitemaps).toEqual([
      'https://www.example.com/sitemap.xml',
      'https://www.example.com/sitemap-blog.xml',
    ]);
    expect(file.warnings).toEqual([]);
  });

  it('reads a file with a byte-order mark, CRLF lines and comments', () => {
    const parsed = parseRobots(
      `${String.fromCharCode(0xfeff)}User-agent: *\r\nDisallow: /a # not for bots\r\n\r\nSitemap: https://x.test/s.xml\r\n`,
    );
    expect(parsed.groups).toEqual([
      { user_agents: ['*'], rules: [{ type: 'disallow', path: '/a', line: 2 }] },
    ]);
    expect(parsed.sitemaps).toEqual(['https://x.test/s.xml']);
  });

  it('warns about a rule that comes before a user-agent line', () => {
    const parsed = parseRobots('Disallow: /a\nUser-agent: *\nDisallow: /b\n');
    expect(parsed.groups).toHaveLength(1);
    expect(parsed.warnings).toEqual(['Line 1: the rule comes before a user-agent line. Crawlers ignore it.']);
  });

  it('warns about a noindex line', () => {
    const parsed = parseRobots('User-agent: *\nNoindex: /a\n');
    expect(parsed.warnings).toEqual(['Line 2: Google does not support noindex in robots.txt.']);
  });

  it('returns an empty file for empty text', () => {
    expect(parseRobots('')).toEqual({ groups: [], sitemaps: [], warnings: [] });
  });
});

describe('testRobots', () => {
  const file = parseRobots(FILE);

  it.each([
    ['/private/report', false, '/private/'],
    ['/private/public-page.html', true, '/private/public-page.html'],
    ['/docs/file.pdf', false, '/*.pdf$'],
    ['/docs/file.pdf?download=1', true, null],
    ['/search?q=hali', false, '/search'],
    ['/', true, null],
  ])('answers %s for a crawler without its own group', (path, allowed, rulePath) => {
    const verdict = testRobots(file, 'SomeBot', path);
    expect(verdict.allowed).toBe(allowed);
    expect(verdict.rule?.path ?? null).toBe(rulePath);
    expect(verdict.group).toBe('*');
  });

  it('uses only the group of the crawler, not the * group', () => {
    expect(testRobots(file, 'Googlebot', '/private/report')).toMatchObject({
      allowed: true,
      group: 'Googlebot',
    });
    expect(testRobots(file, 'googlebot', '/no-google/page')).toMatchObject({
      allowed: false,
      rule: { type: 'disallow', path: '/no-google/', line: 11 },
    });
  });

  it('falls back from Googlebot-News to the Googlebot group', () => {
    expect(testRobots(file, 'Googlebot-News', '/no-google/page').group).toBe('Googlebot');
  });

  it('finds the group for a full User-Agent header', () => {
    const header = 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)';
    expect(testRobots(file, header, '/no-google/page')).toMatchObject({ allowed: false, group: 'Bingbot' });
  });

  it('blocks every path for a crawler with Disallow: /, but never /robots.txt', () => {
    expect(testRobots(file, 'ClaudeBot', '/any/page').allowed).toBe(false);
    expect(testRobots(file, 'ClaudeBot', '/robots.txt').allowed).toBe(true);
  });

  it('accepts a full URL and uses its path and query', () => {
    expect(testRobots(file, 'SomeBot', 'https://www.example.com/search?q=1').allowed).toBe(false);
  });

  it.each([
    ['allow: /p', 'disallow: /', '/page', true],
    ['allow: /folder', 'disallow: /folder', '/folder/page', true],
    ['allow: /page', 'disallow: /*.htm', '/page.htm', false],
    ['allow: /page', 'disallow: /*.ph', '/page.php5', true],
    ['allow: /$', 'disallow: /', '/', true],
    ['allow: /$', 'disallow: /', '/page.htm', false],
  ])('obeys the longest rule and prefers allow on a tie: %s, %s, %s', (first, second, path, allowed) => {
    const parsed = parseRobots(`user-agent: *\n${first}\n${second}\n`);
    expect(testRobots(parsed, 'Googlebot', path).allowed).toBe(allowed);
  });

  it('reads an empty Disallow as allow all', () => {
    const parsed = parseRobots('User-agent: *\nDisallow:\n');
    expect(testRobots(parsed, 'Googlebot', '/anything')).toEqual({ allowed: true, rule: null, group: '*' });
  });

  it('allows every path when no group matches', () => {
    const parsed = parseRobots('User-agent: OtherBot\nDisallow: /\n');
    expect(testRobots(parsed, 'Googlebot', '/page')).toEqual({ allowed: true, rule: null, group: null });
  });

  it('joins the rules of two groups for the same user agent', () => {
    const parsed = parseRobots('User-agent: *\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n');
    expect(testRobots(parsed, 'Googlebot', '/a').allowed).toBe(false);
    expect(testRobots(parsed, 'Googlebot', '/b').allowed).toBe(false);
  });

  it('matches a path with letters outside ASCII in both forms', () => {
    const parsed = parseRobots('User-agent: *\nDisallow: /ürün\n');
    expect(testRobots(parsed, 'Googlebot', '/%C3%BCr%C3%BCn/hali').allowed).toBe(false);
    expect(testRobots(parsed, 'Googlebot', '/ürün/hali').allowed).toBe(false);
    expect(testRobots(parsed, 'Googlebot', '/urun/hali').allowed).toBe(true);
  });
});

describe('parseRobots, lines that are not rules', () => {
  it('keeps one group when a Crawl-delay line is between two user-agent lines', () => {
    const file = parseRobots('User-agent: Googlebot\nCrawl-delay: 5\n\nUser-agent: *\nDisallow: /private/\n');
    expect(file.groups).toHaveLength(1);
    expect(file.groups[0]).toMatchObject({ user_agents: ['Googlebot', '*'], crawl_delay: 5 });
    expect(testRobots(file, 'Googlebot', '/private/x')).toMatchObject({ allowed: false });
  });
});
