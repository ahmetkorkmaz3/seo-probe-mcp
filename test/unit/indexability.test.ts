import { describe, expect, it } from 'vitest';
import { type IndexabilityInput, judgeIndexability } from '../../src/seo/indexability.js';

const URL_A = 'https://www.example.com/a';
const base: IndexabilityInput = {
  status: 200,
  robotsMeta: null,
  xRobotsTag: null,
  canonical: null,
  finalUrl: URL_A,
  robotsAllowed: null,
};

describe('judgeIndexability', () => {
  it('calls a plain 200 page indexable', () => {
    expect(judgeIndexability(base)).toEqual({ indexable: true, reasons: [] });
    expect(judgeIndexability({ ...base, canonical: URL_A, robotsMeta: 'index, follow' }).indexable).toBe(
      true,
    );
  });

  it('reports a status that is not 200', () => {
    expect(judgeIndexability({ ...base, status: 404 })).toEqual({
      indexable: false,
      reasons: ['status_404'],
    });
    expect(judgeIndexability({ ...base, status: 500 }).reasons).toEqual(['status_500']);
  });

  it.each(['noindex', 'NOINDEX, follow', 'none', 'nofollow,noindex'])(
    'reports the robots meta %j',
    (meta) => {
      expect(judgeIndexability({ ...base, robotsMeta: meta }).reasons).toEqual(['noindex_meta']);
    },
  );

  it('reads noindex in a meta tag that has spaces and no commas between the directives', () => {
    expect(judgeIndexability({ ...base, robotsMeta: 'noindex nofollow' }).reasons).toEqual(['noindex_meta']);
  });

  it('does not read nofollow or max-snippet as noindex', () => {
    expect(judgeIndexability({ ...base, robotsMeta: 'nofollow, max-snippet:-1' }).indexable).toBe(true);
  });

  it.each([
    ['noindex', false],
    ['max-snippet:-1, noindex', false],
    ['googlebot: noindex', false],
    ['otherbot: noindex', true],
    ['otherbot: noindex, googlebot: nofollow', true],
    ['unavailable_after: 25 Jun 2030 15:00:00 PST', true],
    ['none', false],
  ])('reads the X-Robots-Tag %j as indexable=%s', (header, indexable) => {
    const verdict = judgeIndexability({ ...base, xRobotsTag: header });
    expect(verdict.indexable).toBe(indexable);
    expect(verdict.reasons).toEqual(indexable ? [] : ['noindex_header']);
  });

  it('reports a canonical that points to a different URL', () => {
    const verdict = judgeIndexability({ ...base, canonical: 'https://www.example.com/b' });
    expect(verdict).toEqual({ indexable: false, reasons: ['canonical_elsewhere'] });
  });

  it('ignores a fragment when it compares the canonical', () => {
    expect(judgeIndexability({ ...base, canonical: `${URL_A}#top` }).indexable).toBe(true);
  });

  it('reads a trailing slash as a different URL', () => {
    expect(judgeIndexability({ ...base, canonical: `${URL_A}/` }).reasons).toEqual(['canonical_elsewhere']);
  });

  it('reports a robots.txt block', () => {
    expect(judgeIndexability({ ...base, robotsAllowed: false }).reasons).toEqual(['blocked_by_robots_txt']);
  });

  it('gives the reasons in a fixed order', () => {
    const verdict = judgeIndexability({
      status: 410,
      robotsMeta: 'noindex',
      xRobotsTag: 'noindex',
      canonical: 'https://www.example.com/b',
      finalUrl: URL_A,
      robotsAllowed: false,
    });
    expect(verdict.reasons).toEqual([
      'status_410',
      'blocked_by_robots_txt',
      'noindex_meta',
      'noindex_header',
      'canonical_elsewhere',
    ]);
  });
});

describe('judgeIndexability, URL forms and robots.txt faults', () => {
  it('reads a percent escape in lower case and in upper case as the same URL', () => {
    expect(
      judgeIndexability({
        ...base,
        finalUrl: 'https://www.example.com/%C3%A7ay',
        canonical: 'https://www.example.com/%c3%a7ay',
      }),
    ).toEqual({ indexable: true, reasons: [] });
  });

  it('reports a robots.txt file that the server did not give', () => {
    expect(judgeIndexability({ ...base, robotsAllowed: false, robotsUnavailable: true })).toEqual({
      indexable: false,
      reasons: ['robots_txt_unavailable'],
    });
  });
});
