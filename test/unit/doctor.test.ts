import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCli } from '../../src/cli/args.js';
import { type DoctorInput, doctorReport, findCredentials } from '../../src/cli/doctor.js';
import { VERSION } from '../../src/version.js';
import { testConfig } from '../helpers/client.js';

const SECRET = 'AIzaSy-secret-key-value';
const NO_CREDENTIALS = {
  found: false,
  source: null,
  path: null,
  type: null,
  quotaProject: false,
  problem: null,
};

function input(overrides: Partial<DoctorInput> = {}): DoctorInput {
  return {
    version: '0.1.0',
    nodeVersion: '22.21.1',
    config: testConfig(),
    apiKeySource: null,
    credentials: NO_CREDENTIALS,
    chrome: { error: 'No Chrome installations found.' },
    ...overrides,
  };
}

describe('doctorReport', () => {
  it('lists the tools that work with no setup', () => {
    const report = doctorReport(input());
    expect(report.ready).toEqual(['page_audit', 'check_urls', 'robots', 'sitemap', 'pagespeed']);
    expect(report.needSetup).toEqual([
      'lighthouse',
      'crux',
      'gsc_sites',
      'gsc_query',
      'gsc_inspect',
      'gsc_sitemaps',
    ]);
    expect(report.exitCode).toBe(0);
    const text = report.lines.join('\n');
    expect(text).toContain('[warn] Google API key: not set');
    expect(text).toContain('SEO_PROBE_GOOGLE_API_KEY');
    expect(text).toContain('[warn] Search Console credentials: not found');
    expect(text).toContain('gcloud auth application-default login');
    expect(text).toContain('[warn] Chrome: not found');
    expect(text).toContain('CHROME_PATH');
  });

  it('lists all tools when the setup is complete, and does not print the key', () => {
    const report = doctorReport(
      input({
        config: testConfig({ googleApiKey: SECRET }),
        apiKeySource: 'SEO_PROBE_GOOGLE_API_KEY',
        credentials: {
          found: true,
          source: 'gcloud',
          path: '/home/u/.config/gcloud/application_default_credentials.json',
          type: 'authorized_user',
          quotaProject: true,
          problem: null,
        },
        chrome: { path: '/usr/bin/chromium' },
      }),
    );
    expect(report.needSetup).toEqual([]);
    expect(report.ready).toHaveLength(11);
    const text = report.lines.join('\n');
    expect(text).toContain('[ok]   Google API key: set (SEO_PROBE_GOOGLE_API_KEY)');
    expect(text).toContain('[ok]   Search Console credentials: user credentials from gcloud');
    expect(text).toContain('[ok]   Chrome: /usr/bin/chromium');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('[warn]');
  });

  it('warns about user credentials with no quota project', () => {
    const report = doctorReport(
      input({
        credentials: {
          found: true,
          source: 'gcloud',
          path: '/x/application_default_credentials.json',
          type: 'authorized_user',
          quotaProject: false,
          problem: null,
        },
      }),
    );
    const text = report.lines.join('\n');
    expect(text).toContain(
      '[warn] Search Console credentials: user credentials from gcloud, with no quota project',
    );
    expect(text).toContain('gcloud auth application-default set-quota-project');
    expect(report.ready).toContain('gsc_query');
  });

  it('tells how to give a service account access to the property', () => {
    const report = doctorReport(
      input({
        credentials: {
          found: true,
          source: 'GOOGLE_APPLICATION_CREDENTIALS',
          path: '/x/key.json',
          type: 'service_account',
          quotaProject: false,
          problem: null,
        },
      }),
    );
    const text = report.lines.join('\n');
    expect(text).toContain('[ok]   Search Console credentials: service account key');
    expect(text).toContain('user of the property');
  });

  it('reports a credentials file that has a problem', () => {
    const report = doctorReport(
      input({
        credentials: {
          found: false,
          source: 'GOOGLE_APPLICATION_CREDENTIALS',
          path: '/x/absent.json',
          type: null,
          quotaProject: false,
          problem: 'The file does not exist.',
        },
      }),
    );
    expect(report.lines.join('\n')).toContain('/x/absent.json: The file does not exist.');
    expect(report.needSetup).toContain('gsc_sites');
  });

  it('fails for a Node.js version that is too old', () => {
    const report = doctorReport(input({ nodeVersion: '20.11.0' }));
    expect(report.exitCode).toBe(1);
    expect(report.lines.join('\n')).toContain('[fail] Node.js 20.11.0');
  });

  it('shows the state of the private address guard', () => {
    expect(doctorReport(input()).lines.join('\n')).toContain('Private addresses: blocked');
    const open = doctorReport(input({ config: testConfig({ allowPrivate: true }) }));
    expect(open.lines.join('\n')).toContain('Private addresses: open');
  });
});

describe('findCredentials', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'seo-probe-doctor-'));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const writeJson = (file: string, value: unknown): string => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
    return file;
  };

  it('finds nothing in an empty home folder', () => {
    expect(findCredentials({}, home, 'linux')).toEqual(NO_CREDENTIALS);
  });

  it('finds the gcloud file and reads only the type and the quota project', () => {
    const file = writeJson(path.join(home, '.config/gcloud/application_default_credentials.json'), {
      type: 'authorized_user',
      client_secret: 'do-not-read',
      refresh_token: 'do-not-read',
      quota_project_id: 'my-project',
    });
    expect(findCredentials({}, home, 'linux')).toEqual({
      found: true,
      source: 'gcloud',
      path: file,
      type: 'authorized_user',
      quotaProject: true,
      problem: null,
    });
  });

  it('prefers GOOGLE_APPLICATION_CREDENTIALS', () => {
    writeJson(path.join(home, '.config/gcloud/application_default_credentials.json'), {
      type: 'authorized_user',
    });
    const key = writeJson(path.join(home, 'key.json'), {
      type: 'service_account',
      private_key: 'do-not-read',
    });
    expect(findCredentials({ GOOGLE_APPLICATION_CREDENTIALS: key }, home, 'linux')).toMatchObject({
      found: true,
      source: 'GOOGLE_APPLICATION_CREDENTIALS',
      path: key,
      type: 'service_account',
    });
  });

  it('reports a file that does not exist and a file that is not JSON', () => {
    const absent = path.join(home, 'absent.json');
    expect(findCredentials({ GOOGLE_APPLICATION_CREDENTIALS: absent }, home, 'linux')).toMatchObject({
      found: false,
      path: absent,
      problem: 'The file does not exist.',
    });
    const bad = path.join(home, 'bad.json');
    writeFileSync(bad, 'not json');
    expect(findCredentials({ GOOGLE_APPLICATION_CREDENTIALS: bad }, home, 'linux')).toMatchObject({
      found: false,
      problem: 'The file is not valid JSON.',
    });
  });

  it('uses CLOUDSDK_CONFIG and, on Windows, APPDATA', () => {
    const custom = writeJson(path.join(home, 'sdk/application_default_credentials.json'), {
      type: 'authorized_user',
    });
    expect(findCredentials({ CLOUDSDK_CONFIG: path.join(home, 'sdk') }, home, 'linux').path).toBe(custom);
    const windows = writeJson(path.join(home, 'AppData/gcloud/application_default_credentials.json'), {
      type: 'authorized_user',
    });
    expect(findCredentials({ APPDATA: path.join(home, 'AppData') }, home, 'win32').path).toBe(windows);
  });
});

describe('parseCli', () => {
  it('reads the commands', () => {
    expect(parseCli([])).toEqual({ kind: 'serve' });
    expect(parseCli(['doctor'])).toEqual({ kind: 'doctor' });
    expect(parseCli(['--help'])).toEqual({ kind: 'help' });
    expect(parseCli(['-h'])).toEqual({ kind: 'help' });
    expect(parseCli(['--version'])).toEqual({ kind: 'version' });
    expect(parseCli(['-v'])).toEqual({ kind: 'version' });
  });

  it('reports an argument that it does not know', () => {
    expect(parseCli(['--port', '80'])).toEqual({ kind: 'unknown', argument: '--port' });
    expect(parseCli(['doctor', 'now'])).toEqual({ kind: 'unknown', argument: 'now' });
  });
});

describe('VERSION', () => {
  it('is the version in package.json', () => {
    const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });
});
