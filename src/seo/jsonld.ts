export interface JsonLdBlock {
  /** The `@type` values at the top level and inside `@graph`. Nested types are not listed. */
  types: string[];
  valid_json: boolean;
  error?: string;
}

const MAX_TYPES = 30;

function collectTypes(data: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const type = record['@type'];
    if (typeof type === 'string') found.push(type);
    else if (Array.isArray(type))
      found.push(...type.filter((item): item is string => typeof item === 'string'));
    if (Array.isArray(record['@graph'])) visit(record['@graph']);
  };
  visit(data);
  return [...new Set(found)].slice(0, MAX_TYPES);
}

/**
 * Parses one JSON-LD script block. It reports the types and a parse error.
 * It gives no verdict about rich result eligibility: Google has no public API for that test.
 */
export function parseJsonLd(raw: string): JsonLdBlock {
  try {
    return { types: collectTypes(JSON.parse(raw)), valid_json: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { types: [], valid_json: false, error: message.slice(0, 160) };
  }
}
