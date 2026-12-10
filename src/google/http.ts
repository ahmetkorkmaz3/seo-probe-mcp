import { ToolError } from '../errors/tool-error.js';

export type GoogleApiName = 'PageSpeed Insights' | 'Chrome UX Report' | 'Search Console';

export interface GoogleCall {
  api: GoogleApiName;
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  /** Statuses that are a result for the caller, not an error. */
  accept?: number[];
  /** A next action for a quota error. */
  quotaHint?: string;
  /** Next actions for a 401 or 403 answer. */
  permissionHints?: [string, ...string[]];
  /** Next actions for other 4xx answers, for example a parameter that the API did not accept. */
  clientHints?: [string, ...string[]];
  /** Values that must not show in an error message, for example the API key. */
  secrets?: string[];
}

export interface GoogleResponse {
  status: number;
  json: unknown;
}

const QUOTA_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
]);
const MAX_MESSAGE = 300;
const WAIT_AND_RETRY = 'Wait for one minute, then do the call again.';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toError(call: GoogleCall, status: number, json: unknown): ToolError {
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const googleStatus = typeof error.status === 'string' ? error.status : null;
  const first = Array.isArray(error.errors) ? error.errors[0] : null;
  const reason = isRecord(first) && typeof first.reason === 'string' ? first.reason : null;
  // Remove each secret before the cut. A cut first can leave a part of a key at the end of the text.
  let said = typeof error.message === 'string' ? error.message : '';
  for (const secret of call.secrets ?? []) {
    if (secret) said = said.split(secret).join('[hidden]');
  }
  said = said.slice(0, MAX_MESSAGE);
  const quote = said ? ` Google says: ${said}` : '';
  const details = {
    api: call.api,
    http_status: status,
    ...(googleStatus ? { google_status: googleStatus } : {}),
    ...(reason ? { reason } : {}),
  };

  if (
    status === 429 ||
    googleStatus === 'RESOURCE_EXHAUSTED' ||
    (reason !== null && QUOTA_REASONS.has(reason))
  ) {
    return new ToolError({
      code: 'GOOGLE_QUOTA_EXCEEDED',
      message: `The ${call.api} API refused the call because of a quota.${quote}`,
      likelyCause: 'There were too many calls in a short time, or the daily quota is empty.',
      retryable: true,
      nextActions: call.quotaHint ? [call.quotaHint, WAIT_AND_RETRY] : [WAIT_AND_RETRY],
      details,
    });
  }
  if (status === 401 || status === 403) {
    return new ToolError({
      code: 'GOOGLE_PERMISSION_DENIED',
      message: `The ${call.api} API refused the credentials (status ${status}).${quote}`,
      likelyCause: 'The key or the account has no access to this API or to this resource.',
      nextActions: call.permissionHints ?? [
        `Make sure that the ${call.api} API is on in the Google Cloud project.`,
      ],
      details,
    });
  }
  const serverFault = status >= 500;
  return new ToolError({
    code: 'GOOGLE_API_ERROR',
    message: `The ${call.api} API answered with the status ${status}.${quote}`,
    likelyCause: serverFault
      ? 'The API had a fault, or the test of the page failed.'
      : 'The API did not accept a parameter.',
    retryable: serverFault,
    nextActions: serverFault
      ? ['Do the call again one time. If it fails again, examine the URL in a browser.']
      : (call.clientHints ?? ['Read the message of Google, correct the parameters, then do the call again.']),
    details,
  });
}

/** Sends one request to a Google API and parses the JSON answer. An error answer becomes a ToolError. */
export async function googleCall(call: GoogleCall, fetchImpl: typeof fetch = fetch): Promise<GoogleResponse> {
  let status: number;
  let raw: string;
  try {
    const response = await fetchImpl(call.url, {
      method: call.method,
      headers: {
        accept: 'application/json',
        ...(call.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...call.headers,
      },
      ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
      signal: AbortSignal.timeout(call.timeoutMs),
      // The request can carry a key. A Google API does not redirect.
      redirect: 'error',
    });
    status = response.status;
    raw = await response.text();
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ToolError({
      code: timedOut ? 'TIMEOUT' : 'FETCH_FAILED',
      message: timedOut
        ? `The ${call.api} API did not answer in ${Math.round(call.timeoutMs / 1000)} seconds.`
        : `The request to the ${call.api} API failed before an answer came.`,
      likelyCause: timedOut
        ? 'The API is slow for this request.'
        : 'The network is down, or a proxy or a firewall blocks googleapis.com.',
      retryable: true,
      nextActions: ['Do the call again one time.'],
      details: { api: call.api },
    });
  }
  let json: unknown = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    json = null;
  }
  if ((status >= 200 && status < 300) || call.accept?.includes(status)) return { status, json };
  throw toError(call, status, json);
}
