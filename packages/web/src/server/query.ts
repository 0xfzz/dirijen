/**
 * Shared HTTP query primitive parsers.
 *
 * Boolean query parameters accept the documented `1/true/0/false` spellings
 * (empty/absent means "not supplied") and reject anything else consistently
 * with `400 INVALID_QUERY`.
 */

import { HttpError } from './http.ts';

export function parseOptionalBoolQuery(raw: string | undefined, field: string): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new HttpError(400, 'INVALID_QUERY', `'${field}' must be boolean (0/1/true/false)`);
}

export function parseBoolQuery(raw: string | undefined, field: string): boolean {
  return parseOptionalBoolQuery(raw, field) ?? false;
}

export function parseBoolQueryDefault(raw: string | undefined, field: string, fallback: boolean): boolean {
  return parseOptionalBoolQuery(raw, field) ?? fallback;
}
