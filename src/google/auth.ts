import { ToolError } from '../errors/tool-error.js';

/** The tools only read Search Console data, so the server asks for the read-only scope. */
export const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';

export const LOGIN_COMMAND = `gcloud auth application-default login --scopes=${GSC_SCOPE},https://www.googleapis.com/auth/cloud-platform`;

export interface AuthProvider {
  /** Gives the request headers for one call, for example `authorization` and `x-goog-user-project`. */
  headers(url: string): Promise<Record<string, string>>;
}

/** The part of `GoogleAuth` that the server uses. */
export interface AuthClient {
  getRequestHeaders(url?: string): Promise<Headers | Record<string, string>>;
}

export interface AuthDeps {
  /** Makes the auth client. A test supplies its own. */
  load?: () => Promise<AuthClient>;
}

const MAX_REASON = 200;

async function loadDefault(): Promise<AuthClient> {
  // The import is lazy: a server that uses no Search Console tool does not load the library.
  const { GoogleAuth } = await import('google-auth-library');
  return new GoogleAuth({ scopes: [GSC_SCOPE] });
}

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** The network error code of an error or of one of its causes. */
function networkCode(err: unknown): string | null {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && NETWORK_CODES.has(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

function toError(err: unknown): ToolError {
  const network = networkCode(err);
  if (network !== null) {
    // The credentials are possibly correct. A sign-in does not help when the network is down.
    return new ToolError({
      code: 'FETCH_FAILED',
      message: 'The server did not get an access token from Google.',
      likelyCause: `The network connection to Google did not work: ${network}`,
      retryable: true,
      nextActions: ['Make sure that this machine has a network connection.', 'Retry one time.'],
    });
  }
  const reason = (err instanceof Error ? err.message : String(err)).slice(0, MAX_REASON);
  const absent = /could not load the default credentials|does not exist|not a file/i.test(reason);
  return new ToolError({
    code: 'MISSING_GOOGLE_CREDENTIALS',
    message: absent
      ? `The server found no Google credentials for Search Console. Detail: ${reason}`
      : `Google did not accept the stored credentials. Detail: ${reason}`,
    likelyCause: absent
      ? 'Application Default Credentials are not set up on this machine.'
      : 'The stored credentials are too old, or they do not have the Search Console scope.',
    nextActions: [
      `Ask the user to run this command in a terminal: ${LOGIN_COMMAND}`,
      'As an alternative, ask the user to set GOOGLE_APPLICATION_CREDENTIALS to the key file of a service account that is a user of the Search Console property.',
      'The tools page_audit, check_urls, robots, sitemap and pagespeed work with no credentials.',
    ],
  });
}

/**
 * Application Default Credentials for the Search Console API. The server starts with no credentials.
 * The first Search Console call loads them. A failure is not kept, so the user can correct the setup
 * while the server runs.
 */
export function createAuth(deps: AuthDeps = {}): AuthProvider {
  const load = deps.load ?? loadDefault;
  let client: Promise<AuthClient> | null = null;
  return {
    async headers(url) {
      try {
        client ??= load();
        const raw = await (await client).getRequestHeaders(url);
        const headers: Record<string, string> = {};
        if (raw instanceof Headers) {
          raw.forEach((value, name) => {
            headers[name.toLowerCase()] = value;
          });
        } else {
          for (const [name, value] of Object.entries(raw)) {
            if (typeof value === 'string') headers[name.toLowerCase()] = value;
          }
        }
        return headers;
      } catch (err) {
        client = null;
        throw toError(err);
      }
    },
  };
}
