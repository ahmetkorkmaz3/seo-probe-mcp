import { comparableUrl } from './url.js';

export interface IndexabilityInput {
  status: number;
  robotsMeta: string | null;
  xRobotsTag: string | null;
  canonical: string | null;
  finalUrl: string;
  /** The robots.txt answer for Googlebot. `null` when the caller did not examine robots.txt. */
  robotsAllowed: boolean | null;
  /** True when robots.txt gave a server error or the status 429. Google then crawls no URL of the site. */
  robotsUnavailable?: boolean;
}

export interface Indexability {
  /** True when no signal on the page or in the response stops a search engine from indexing it. */
  indexable: boolean;
  /**
   * `status_<code>`, `robots_txt_unavailable`, `blocked_by_robots_txt`, `noindex_meta`, `noindex_header`,
   * `canonical_elsewhere`.
   */
  reasons: string[];
}

/** Directives that carry a value after a colon. The text before the colon is not a user agent. */
const VALUE_DIRECTIVES = new Set([
  'unavailable_after',
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
]);

function hasNoindex(directives: string): boolean {
  // Some pages put spaces and no commas between the directives. Google reads these tags also.
  return directives
    .toLowerCase()
    .split(/[,\s]+/)
    .some((token) => token === 'noindex' || token === 'none');
}

/** Reads an X-Robots-Tag header. A rule with a user agent prefix counts only when the agent is Googlebot. */
function headerHasNoindex(header: string): boolean {
  let agent: string | null = null;
  for (const raw of header.toLowerCase().split(',')) {
    let token = raw.trim();
    const colon = token.indexOf(':');
    if (colon > 0) {
      const prefix = token.slice(0, colon).trim();
      if (!VALUE_DIRECTIVES.has(prefix) && /^[a-z0-9_-]+$/.test(prefix)) {
        agent = prefix;
        token = token.slice(colon + 1).trim();
      }
    }
    const applies = agent === null || agent === 'googlebot';
    if (applies && (token === 'noindex' || token === 'none')) return true;
  }
  return false;
}

/** Says if a page is indexable, from the response status, the robots signals and the canonical link. */
export function judgeIndexability(input: IndexabilityInput): Indexability {
  const reasons: string[] = [];
  if (input.status !== 200) reasons.push(`status_${input.status}`);
  if (input.robotsUnavailable) reasons.push('robots_txt_unavailable');
  else if (input.robotsAllowed === false) reasons.push('blocked_by_robots_txt');
  if (input.robotsMeta && hasNoindex(input.robotsMeta)) reasons.push('noindex_meta');
  if (input.xRobotsTag && headerHasNoindex(input.xRobotsTag)) reasons.push('noindex_header');
  if (input.canonical && comparableUrl(input.canonical) !== comparableUrl(input.finalUrl)) {
    reasons.push('canonical_elsewhere');
  }
  return { indexable: reasons.length === 0, reasons };
}
