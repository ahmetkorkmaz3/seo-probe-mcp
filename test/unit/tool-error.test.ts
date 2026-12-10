import { describe, expect, it } from 'vitest';
import { ToolError, toToolErrorResult } from '../../src/errors/tool-error.js';
import { jsonResult } from '../../src/tools/result.js';

describe('ToolError', () => {
  it('becomes an error result with a payload the agent can act on', () => {
    const err = new ToolError({
      code: 'MISSING_GOOGLE_API_KEY',
      message: 'The crux tool needs a Google API key.',
      likelyCause: 'GOOGLE_API_KEY is not set.',
      nextActions: ['Set GOOGLE_API_KEY in the MCP server environment.'],
    });
    const result = toToolErrorResult(err);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      error: {
        code: 'MISSING_GOOGLE_API_KEY',
        message: 'The crux tool needs a Google API key.',
        likely_cause: 'GOOGLE_API_KEY is not set.',
        retryable: false,
        next_actions: ['Set GOOGLE_API_KEY in the MCP server environment.'],
      },
    });
    const first = result.content[0];
    expect(first?.type).toBe('text');
    expect(JSON.parse(first?.text ?? '')).toEqual(result.structuredContent);
  });

  it('keeps the details and the retryable flag', () => {
    const err = new ToolError({
      code: 'TIMEOUT',
      message: 'The request did not finish in 15000 ms.',
      likelyCause: 'The server is slow.',
      retryable: true,
      nextActions: ['Retry one time.'],
      details: { url: 'https://example.com/' },
    });
    const payload = toToolErrorResult(err).structuredContent as { error: Record<string, unknown> };
    expect(payload.error.retryable).toBe(true);
    expect(payload.error.details).toEqual({ url: 'https://example.com/' });
  });

  it('maps an unknown error to INTERNAL_ERROR and keeps its message', () => {
    const result = toToolErrorResult(new Error('boom'));
    const payload = result.structuredContent as { error: { code: string; likely_cause: string } };
    expect(result.isError).toBe(true);
    expect(payload.error.code).toBe('INTERNAL_ERROR');
    expect(payload.error.likely_cause).toContain('boom');
  });
});

describe('jsonResult', () => {
  it('gives the same value as structured content and as JSON text', () => {
    const result = jsonResult({ a: 1 });
    expect(result.structuredContent).toEqual({ a: 1 });
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({ a: 1 });
    expect(result.isError).toBeUndefined();
  });

  it('puts the prefix before the JSON text', () => {
    const result = jsonResult({ a: 1 }, 'One line summary.');
    expect(result.content[0]?.text.startsWith('One line summary.\n\n{')).toBe(true);
  });
});
