import { z } from 'zod';

export const ToolErrorCode = z.enum([
  'INVALID_URL',
  'HOST_NOT_ALLOWED',
  'FETCH_FAILED',
  'TIMEOUT',
  'TOO_MANY_REDIRECTS',
  'MISSING_GOOGLE_API_KEY',
  'MISSING_GOOGLE_CREDENTIALS',
  'GOOGLE_PERMISSION_DENIED',
  'GOOGLE_QUOTA_EXCEEDED',
  'GOOGLE_API_ERROR',
  'CHROME_NOT_FOUND',
  'LIGHTHOUSE_FAILED',
  'INVALID_PARAMS',
  'INTERNAL_ERROR',
]);
export type ToolErrorCode = z.infer<typeof ToolErrorCode>;

export const ToolErrorPayload = z.object({
  error: z.object({
    code: ToolErrorCode,
    message: z.string(),
    likely_cause: z.string(),
    retryable: z.boolean(),
    next_actions: z.array(z.string()).min(1),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ToolErrorPayload = z.infer<typeof ToolErrorPayload>;

export interface ToolErrorInit {
  code: ToolErrorCode;
  message: string;
  likelyCause: string;
  retryable?: boolean;
  nextActions: [string, ...string[]];
  details?: Record<string, unknown>;
}

/**
 * A tool call that did not work. Do not use it for a finding about a site:
 * a 404 page or an absent sitemap is a result, not an error.
 */
export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly likelyCause: string;
  readonly retryable: boolean;
  readonly nextActions: string[];
  readonly details: Record<string, unknown> | undefined;

  constructor(init: ToolErrorInit) {
    super(init.message);
    this.name = 'ToolError';
    this.code = init.code;
    this.likelyCause = init.likelyCause;
    this.retryable = init.retryable ?? false;
    this.nextActions = init.nextActions;
    this.details = init.details;
  }

  toPayload(): ToolErrorPayload {
    return {
      error: {
        code: this.code,
        message: this.message,
        likely_cause: this.likelyCause,
        retryable: this.retryable,
        next_actions: this.nextActions,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export interface ToolResultShape {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function toToolErrorResult(err: unknown): ToolResultShape {
  const toolError =
    err instanceof ToolError
      ? err
      : new ToolError({
          code: 'INTERNAL_ERROR',
          message: 'The server had an internal error while it handled this call.',
          likelyCause: err instanceof Error ? `Bug or unexpected state: ${err.message}` : 'Unknown error.',
          retryable: true,
          nextActions: ['Retry the same call one time. If it fails again, report the error to a human.'],
        });
  const payload = toolError.toPayload();
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}
