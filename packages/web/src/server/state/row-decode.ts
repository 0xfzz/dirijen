/**
 * Shared persisted-row decoding helpers: Valibot validation with typed
 * success/failure results so stores can warn and skip malformed rows instead of
 * trusting casts.
 */

import * as v from 'valibot';

export type DecodeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export type RowSchema<T = unknown> = v.BaseSchema<unknown, T, v.BaseIssue<unknown>>;

export function summarizeIssues(issues: readonly v.BaseIssue<unknown>[]): string {
  const parts = issues.map((issue) => {
    const path = issue.path?.map((item) => String(item.key)).join('.') ?? '';
    return path === '' ? issue.message : `${path}: ${issue.message}`;
  });
  return parts.length > 0 ? parts.join('; ') : 'invalid shape';
}

export function decodeRow<TSchema extends RowSchema>(
  schema: TSchema,
  raw: unknown,
): DecodeResult<v.InferOutput<TSchema>> {
  const parsed = v.safeParse(schema, raw);
  if (parsed.success) return { ok: true, value: parsed.output };
  return { ok: false, error: summarizeIssues(parsed.issues) };
}

export function parseJsonValue(raw: string): DecodeResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function decodeJsonRow<TSchema extends RowSchema>(
  schema: TSchema,
  raw: string,
): DecodeResult<v.InferOutput<TSchema>> {
  const json = parseJsonValue(raw);
  if (!json.ok) return json;
  return decodeRow(schema, json.value);
}
