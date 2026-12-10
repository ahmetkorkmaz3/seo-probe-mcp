import { z } from 'zod';
import { ToolError } from '../errors/tool-error.js';
import { SITES_HINT } from '../google/gsc.js';

export const SiteUrlInput = z
  .string()
  .min(1)
  .max(2048)
  .describe(
    'The Search Console property, exactly as gsc_sites lists it: "sc-domain:example.com" for a domain property or "https://www.example.com/" for a URL prefix property.',
  );

const DOMAIN_PROPERTY = /^sc-domain:[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;

/** Gives the property name in the form that the API accepts. Throws INVALID_PARAMS for other text. */
export function normalizeSiteUrl(raw: string): string {
  const value = raw.trim();
  if (DOMAIN_PROPERTY.test(value)) return value.toLowerCase();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      // A URL prefix property ends with a slash. "https://www.example.com" means "https://www.example.com/".
      return url.pathname === '/' && !url.search && !url.hash ? `${url.origin}/` : value;
    } catch {
      // The error below covers this.
    }
  }
  throw new ToolError({
    code: 'INVALID_PARAMS',
    message: `"${value.slice(0, 200)}" is not the name of a Search Console property.`,
    likelyCause:
      'A property name is "sc-domain:example.com" (domain property) or "https://www.example.com/" (URL prefix property).',
    nextActions: [SITES_HINT],
  });
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The API gives 64-bit numbers as strings. */
export function count(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}

export function strings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').slice(0, max);
}
