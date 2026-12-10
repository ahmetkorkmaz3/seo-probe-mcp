import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { type Config, loadConfig } from '../config.js';
import { LOGIN_COMMAND } from '../google/auth.js';
import { VERSION } from '../version.js';

export interface CredentialsInfo {
  found: boolean;
  source: 'GOOGLE_APPLICATION_CREDENTIALS' | 'gcloud' | null;
  path: string | null;
  /** The `type` field of the file, for example `authorized_user` or `service_account`. */
  type: string | null;
  quotaProject: boolean;
  problem: string | null;
}

export interface DoctorInput {
  version: string;
  nodeVersion: string;
  config: Config;
  /** The environment variable that holds the API key. The report never prints the key. */
  apiKeySource: 'SEO_PROBE_GOOGLE_API_KEY' | 'GOOGLE_API_KEY' | null;
  credentials: CredentialsInfo;
  chrome: { path: string } | { error: string };
}

export interface DoctorReport {
  lines: string[];
  /** The tools that work with the setup of this machine. */
  ready: string[];
  needSetup: string[];
  exitCode: number;
}

const MIN_NODE = [22, 19] as const;
const ADC_FILE = 'application_default_credentials.json';
const LOCAL_TOOLS = ['page_audit', 'check_urls', 'robots', 'sitemap', 'pagespeed'];
const GSC_TOOLS = ['gsc_sites', 'gsc_query', 'gsc_inspect', 'gsc_sitemaps'];

/**
 * Finds the Application Default Credentials file in the places that the Google auth library uses.
 * It reads only the type and the quota project. It does not call Google.
 */
export function findCredentials(env: NodeJS.ProcessEnv, home: string, platform: string): CredentialsInfo {
  const fromEnv = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const configDir =
    env.CLOUDSDK_CONFIG?.trim() ||
    (platform === 'win32' && env.APPDATA
      ? path.join(env.APPDATA, 'gcloud')
      : path.join(home, '.config', 'gcloud'));
  const file = fromEnv || path.join(configDir, ADC_FILE);
  const source = fromEnv ? ('GOOGLE_APPLICATION_CREDENTIALS' as const) : ('gcloud' as const);
  const none: CredentialsInfo = {
    found: false,
    source: null,
    path: null,
    type: null,
    quotaProject: false,
    problem: null,
  };

  if (!existsSync(file)) {
    // An absent gcloud file is the normal state of a new machine. An absent file from the variable is a fault.
    return fromEnv ? { ...none, source, path: file, problem: 'The file does not exist.' } : none;
  }
  try {
    const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      found: true,
      source,
      path: file,
      type: typeof json.type === 'string' ? json.type : null,
      quotaProject: typeof json.quota_project_id === 'string' && json.quota_project_id !== '',
      problem: null,
    };
  } catch {
    return { ...none, source, path: file, problem: 'The file is not valid JSON.' };
  }
}

function nodeIsCurrent(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** Makes the report of the `doctor` command from facts about the machine. */
export function doctorReport(input: DoctorInput): DoctorReport {
  const lines: string[] = [`seo-probe-mcp ${input.version} doctor`, ''];
  const ok = (text: string): number => lines.push(`[ok]   ${text}`);
  const warn = (text: string): number => lines.push(`[warn] ${text}`);
  const more = (text: string): number => lines.push(`       ${text}`);
  const ready = [...LOCAL_TOOLS];
  const needSetup: string[] = [];
  let exitCode = 0;

  if (nodeIsCurrent(input.nodeVersion)) ok(`Node.js ${input.nodeVersion}`);
  else {
    lines.push(`[fail] Node.js ${input.nodeVersion}. The server needs ${MIN_NODE.join('.')} or later.`);
    exitCode = 1;
  }

  if ('path' in input.chrome) {
    ok(`Chrome: ${input.chrome.path}`);
    ready.push('lighthouse');
  } else {
    warn(`Chrome: not found. ${input.chrome.error}`);
    more('The lighthouse tool needs Chrome or Chromium. Install it, or set CHROME_PATH to the program.');
    needSetup.push('lighthouse');
  }

  if (input.apiKeySource !== null) {
    ok(`Google API key: set (${input.apiKeySource})`);
    ready.push('crux');
  } else {
    warn('Google API key: not set');
    more('The crux tool needs a key. The pagespeed tool works with no key, on a small quota.');
    more('Set SEO_PROBE_GOOGLE_API_KEY in the configuration of the MCP server.');
    needSetup.push('crux');
  }

  const credentials = input.credentials;
  if (!credentials.found) {
    const detail = credentials.problem !== null ? `${credentials.path}: ${credentials.problem}` : 'not found';
    warn(`Search Console credentials: ${detail}`);
    more(`Run: ${LOGIN_COMMAND}`);
    more('As an alternative, set GOOGLE_APPLICATION_CREDENTIALS to the key file of a service account.');
    needSetup.push(...GSC_TOOLS);
  } else {
    ready.push(...GSC_TOOLS);
    if (credentials.type === 'service_account') {
      ok(`Search Console credentials: service account key (${credentials.path})`);
      more('Make sure that the service account is a user of the property in Search Console.');
    } else if (credentials.type === 'authorized_user' && !credentials.quotaProject) {
      warn(
        `Search Console credentials: user credentials from gcloud, with no quota project (${credentials.path})`,
      );
      more('Run: gcloud auth application-default set-quota-project PROJECT_ID');
      more('The Google Search Console API must be on in that project.');
    } else {
      const kind =
        credentials.type === 'authorized_user'
          ? 'user credentials from gcloud'
          : `type ${credentials.type ?? 'unknown'}`;
      ok(`Search Console credentials: ${kind} (${credentials.path})`);
    }
    more('The doctor does not call Google. Call the gsc_sites tool to test the credentials.');
  }

  lines.push(
    `[info] Private addresses: ${input.config.allowPrivate ? 'open (SEO_PROBE_ALLOW_PRIVATE is set)' : 'blocked. Loopback is open. Set SEO_PROBE_ALLOW_PRIVATE=1 to open the others.'}`,
  );
  lines.push('', `Tools that work now: ${ready.join(', ')}`);
  if (needSetup.length > 0) lines.push(`Tools that need setup: ${needSetup.join(', ')}`);
  return { lines, ready, needSetup, exitCode };
}

/** Examines this machine and writes the report with `log`. Gives the exit code. */
export async function runDoctor(env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<number> {
  const config = loadConfig(env);
  let chrome: DoctorInput['chrome'];
  if (config.chromePath !== undefined) {
    chrome = existsSync(config.chromePath)
      ? { path: config.chromePath }
      : { error: `CHROME_PATH is "${config.chromePath}" and that file does not exist.` };
  } else {
    try {
      const launcher = await import('chrome-launcher');
      chrome = { path: launcher.getChromePath() };
    } catch (err) {
      chrome = { error: err instanceof Error ? err.message : String(err) };
    }
  }
  const report = doctorReport({
    version: VERSION,
    nodeVersion: process.versions.node,
    config,
    apiKeySource: env.SEO_PROBE_GOOGLE_API_KEY?.trim()
      ? 'SEO_PROBE_GOOGLE_API_KEY'
      : env.GOOGLE_API_KEY?.trim()
        ? 'GOOGLE_API_KEY'
        : null,
    credentials: findCredentials(env, homedir(), process.platform),
    chrome,
  });
  for (const line of report.lines) log(line);
  return report.exitCode;
}
