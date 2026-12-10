import type { PageSignals } from './html.js';
import type { Indexability } from './indexability.js';
import { comparableUrl } from './url.js';

export interface Issue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface IssueContext {
  indexability: Indexability;
  finalUrl: string;
  /** True when the body was longer than the size cap. */
  truncated?: boolean;
}

/** Lengths after which Google often cuts the text in a search result. These are conventions, not rules. */
const TITLE_SOFT_LIMIT = 60;
const DESCRIPTION_SOFT_LIMIT = 160;

const REASON_ISSUES: Record<string, Omit<Issue, 'code'>> = {
  robots_txt_unavailable: {
    severity: 'error',
    message:
      'The robots.txt file gave a server error or the status 429. Google reads this as a block of the full site.',
  },
  blocked_by_robots_txt: {
    severity: 'warning',
    message: 'The robots.txt file does not let Googlebot crawl this URL.',
  },
  noindex_meta: { severity: 'warning', message: 'A robots meta tag has noindex.' },
  noindex_header: { severity: 'warning', message: 'The X-Robots-Tag response header has noindex.' },
  canonical_elsewhere: { severity: 'warning', message: 'The canonical link points to a different URL.' },
};

/** Turns indexability reasons into issues. A `status_<code>` reason becomes an error. */
export function reasonIssues(reasons: string[]): Issue[] {
  const issues: Issue[] = [];
  for (const reason of reasons) {
    const known = REASON_ISSUES[reason];
    if (known) issues.push({ code: reason, ...known });
    else if (reason.startsWith('status_')) {
      issues.push({
        code: reason,
        severity: 'error',
        message: `The final response has the status ${reason.slice('status_'.length)}.`,
      });
    }
  }
  return issues;
}

/** Lists the faults of one page. When the status is not 200, only the status is an issue. */
export function pageIssues(signals: PageSignals, ctx: IssueContext): Issue[] {
  const issues: Issue[] = [];
  const add = (code: string, severity: Issue['severity'], message: string): void => {
    issues.push({ code, severity, message });
  };

  const statusReason = ctx.indexability.reasons.find((reason) => reason.startsWith('status_'));
  if (statusReason) {
    add(statusReason, 'error', `The final response has the status ${statusReason.slice('status_'.length)}.`);
    return issues;
  }
  for (const reason of ctx.indexability.reasons) {
    const known = REASON_ISSUES[reason];
    if (known) issues.push({ code: reason, ...known });
  }

  if (signals.title === null) add('title_missing', 'error', 'The page has no title element.');
  else if (signals.title.length > TITLE_SOFT_LIMIT) {
    add(
      'title_long',
      'info',
      `The title has ${signals.title.length} characters. Google often cuts a title after about ${TITLE_SOFT_LIMIT}.`,
    );
  }
  if (signals.title_count > 1) {
    add('title_multiple', 'warning', `The page has ${signals.title_count} title elements.`);
  }

  if (signals.meta_description === null) {
    add('meta_description_missing', 'warning', 'The page has no meta description.');
  } else if (signals.meta_description.length > DESCRIPTION_SOFT_LIMIT) {
    add(
      'meta_description_long',
      'info',
      `The meta description has ${signals.meta_description.length} characters. Google often cuts it after about ${DESCRIPTION_SOFT_LIMIT}.`,
    );
  }

  if (signals.h1.length === 0) add('h1_missing', 'warning', 'The page has no h1 heading.');
  else if (signals.h1.length > 1)
    add('h1_multiple', 'info', `The page has ${signals.h1.length} or more h1 headings.`);

  if (signals.canonical_count === 0) add('canonical_missing', 'warning', 'The page has no canonical link.');
  else if (signals.canonical_count > 1) {
    add(
      'canonical_multiple',
      'error',
      `The page has ${signals.canonical_count} canonical links. Google can ignore all of them.`,
    );
  } else if (signals.canonical === null) {
    add('canonical_invalid', 'error', 'The href of the canonical link is not a valid URL.');
  }

  if (signals.lang === null) add('lang_missing', 'info', 'The html element has no lang attribute.');
  if (signals.viewport === null) add('viewport_missing', 'warning', 'The page has no viewport meta tag.');

  // When the page has more links than the parser kept, an absent entry proves nothing.
  if (signals.hreflang.length > 0 && signals.hreflang_count <= signals.hreflang.length) {
    const self = comparableUrl(ctx.finalUrl);
    if (!signals.hreflang.some((entry) => comparableUrl(entry.href) === self)) {
      add('hreflang_no_self', 'warning', 'The hreflang links do not include this page.');
    }
    if (!signals.hreflang.some((entry) => entry.lang.toLowerCase() === 'x-default')) {
      add('hreflang_no_x_default', 'info', 'The hreflang links have no x-default entry.');
    }
  }

  const badBlocks = signals.structured_data.filter((block) => !block.valid_json).length;
  if (badBlocks > 0) {
    add('structured_data_invalid_json', 'error', `${badBlocks} JSON-LD block(s) do not parse as JSON.`);
  }

  if (signals.images.missing_alt > 0) {
    add(
      'images_missing_alt',
      'warning',
      `${signals.images.missing_alt} of ${signals.images.total} images have no alt attribute.`,
    );
  }

  if (!signals.open_graph['og:title'] || !signals.open_graph['og:image']) {
    add('open_graph_incomplete', 'info', 'The page has no og:title tag or no og:image tag.');
  }

  if (ctx.truncated) {
    add(
      'body_truncated',
      'info',
      'The body was longer than the size cap. The counts cover the first part only.',
    );
  }
  return issues;
}
