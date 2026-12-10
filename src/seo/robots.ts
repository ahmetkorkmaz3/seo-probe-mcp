export interface RobotsRule {
  type: 'allow' | 'disallow';
  path: string;
  /** The line in the file, counted from 1. */
  line: number;
}

export interface RobotsGroup {
  user_agents: string[];
  rules: RobotsRule[];
  crawl_delay?: number;
}

export interface RobotsFile {
  groups: RobotsGroup[];
  sitemaps: string[];
  warnings: string[];
}

export interface RobotsVerdict {
  allowed: boolean;
  /** The rule that decided the answer. `null` when no rule matched. */
  rule: RobotsRule | null;
  /** The user agent name of the group that the crawler obeys. `null` when no group matched. */
  group: string | null;
}

const MAX_WARNINGS = 20;
const BYTE_ORDER_MARK = 0xfeff;

/** Parses a robots.txt file. It keeps unknown lines out and it never throws. */
export function parseRobots(text: string): RobotsFile {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  const warnings: string[] = [];
  const warn = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) warnings.push(message);
  };
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;

  const unmarked = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  const lines = unmarked.split(/\r\n|\r|\n/);
  for (const [index, rawLine] of lines.entries()) {
    const lineNo = index + 1;
    const hash = rawLine.indexOf('#');
    const line = (hash >= 0 ? rawLine.slice(0, hash) : rawLine).trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) {
      warn(`Line ${lineNo}: the line has no colon. Crawlers ignore it.`);
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      // Consecutive user-agent lines share one group. A user-agent line after a rule starts a new group.
      if (!current || !lastWasAgent) {
        current = { user_agents: [], rules: [] };
        groups.push(current);
      }
      current.user_agents.push(value);
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (!current) {
        warn(`Line ${lineNo}: the rule comes before a user-agent line. Crawlers ignore it.`);
        continue;
      }
      current.rules.push({ type: key, path: value, line: lineNo });
    } else if (key === 'crawl-delay') {
      // Google ignores this line. Thus it does not end a run of user-agent lines (RFC 9309, 2.2.4).
      const delay = Number(value);
      if (current && value !== '' && Number.isFinite(delay)) current.crawl_delay = delay;
    } else if (key === 'sitemap') {
      if (value) sitemaps.push(value);
    } else if (key === 'noindex') {
      warn(`Line ${lineNo}: Google does not support noindex in robots.txt.`);
    }
  }
  return { groups, sitemaps, warnings };
}

/** Percent-encodes letters outside ASCII and puts existing escapes in upper case, so both forms compare equal. */
function normalizePath(value: string): string {
  return value
    .replace(/[^\p{ASCII}]+/gu, (run) => encodeURIComponent(run))
    .replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase());
}

function toPath(input: string): string {
  let path = input.trim();
  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      path = url.pathname + url.search;
    } catch {
      // Keep the text. The match below treats it as a path.
    }
  }
  if (!path.startsWith('/')) path = `/${path}`;
  return normalizePath(path);
}

/**
 * Matches a rule path against a URL path. `*` matches any text and a final `$` matches the end.
 * The match uses no regular expression, so a hostile robots.txt file cannot make it slow.
 */
function ruleMatches(rulePath: string, path: string): boolean {
  const anchored = rulePath.endsWith('$');
  const parts = (anchored ? rulePath.slice(0, -1) : rulePath).split('*');
  const first = parts[0] ?? '';
  if (!path.startsWith(first)) return false;
  if (parts.length === 1) return !anchored || path.length === first.length;
  let position = first.length;
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i] ?? '';
    if (anchored && i === parts.length - 1) {
      return part.length <= path.length - position && path.endsWith(part);
    }
    const found = path.indexOf(part, position);
    if (found < 0) return false;
    position = found + part.length;
  }
  return true;
}

/**
 * Finds the group a crawler obeys. Order: the exact name, then a shorter name (`googlebot-news` to
 * `googlebot`), then, for a full User-Agent header, the longest group name inside it, then `*`.
 */
function matchAgent(names: Map<string, string>, userAgent: string): string | null {
  const agent = userAgent.trim().toLowerCase();
  if (agent !== '*' && names.has(agent)) return agent;
  if (/[\s/]/.test(agent)) {
    let best: string | null = null;
    for (const name of names.keys()) {
      if (name && name !== '*' && agent.includes(name) && (best === null || name.length > best.length)) {
        best = name;
      }
    }
    if (best !== null) return best;
  } else {
    let token = agent;
    while (token.includes('-')) {
      token = token.slice(0, token.lastIndexOf('-'));
      if (names.has(token)) return token;
    }
  }
  return names.has('*') ? '*' : null;
}

/**
 * Says if a crawler can fetch a path, by the rules of RFC 9309: the most specific group, the longest
 * matching rule, and `allow` on a tie. `path` can be a path or a full URL.
 */
export function testRobots(file: RobotsFile, userAgent: string, path: string): RobotsVerdict {
  const names = new Map<string, string>();
  for (const group of file.groups) {
    for (const name of group.user_agents) {
      const key = name.toLowerCase();
      if (!names.has(key)) names.set(key, name);
    }
  }
  const matched = matchAgent(names, userAgent);
  if (matched === null) return { allowed: true, rule: null, group: null };
  const group = names.get(matched) ?? matched;

  const target = toPath(path);
  if (target === '/robots.txt') return { allowed: true, rule: null, group };

  let best: RobotsRule | null = null;
  let bestLength = -1;
  for (const candidate of file.groups) {
    if (!candidate.user_agents.some((name) => name.toLowerCase() === matched)) continue;
    for (const rule of candidate.rules) {
      if (rule.path === '') continue; // An empty Disallow allows everything.
      const pattern = normalizePath(rule.path);
      if (!ruleMatches(pattern, target)) continue;
      const longer = pattern.length > bestLength;
      const tieForAllow = pattern.length === bestLength && rule.type === 'allow' && best?.type === 'disallow';
      if (longer || tieForAllow) {
        best = rule;
        bestLength = pattern.length;
      }
    }
  }
  return { allowed: best === null || best.type === 'allow', rule: best, group };
}
