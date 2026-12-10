import type { ToolResultShape } from '../errors/tool-error.js';

/** Success result: structured content plus the same JSON as text for clients that ignore structured content. */
export function jsonResult(value: object, prefix?: string): ToolResultShape {
  const json = JSON.stringify(value, null, 2);
  return {
    content: [{ type: 'text', text: prefix ? `${prefix}\n\n${json}` : json }],
    structuredContent: value as Record<string, unknown>,
  };
}
