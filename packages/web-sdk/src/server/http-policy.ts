/**
 * Pure request/response policy helpers extracted from the server HTTP module.
 *
 * The Hono/Kernel boundary reads bytes with Node `Buffer` and request streams;
 * the JSON parsing/validation rules and byte-limit decision are independent of
 * those bindings, so the production helpers delegate here for direct testing
 * and formal modeling.
 */
import * as v from 'valibot';
import { HttpError } from '../shared/http-error.ts';

export function formatValibotIssues(issues: [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]]): string {
  const first = issues[0];
  const path = first.path?.map((part) => String(part.key)).join('.');
  return path ? `${path}: ${first.message}` : first.message;
}

/** True when a declared `content-length` header is finite and over the bound. */
export function declaredContentLengthExceeds(header: string | null, maxBytes: number): boolean {
  if (header === null) return false;
  const declared = Number(header);
  return Number.isFinite(declared) && declared > maxBytes;
}

/**
 * Parse and Valibot-validate a raw JSON text body. Empty bodies are rejected as
 * `400 INVALID_JSON` unless `optional` is true (then `{}` is validated).
 */
export function parseJsonBodyText<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  rawBodyText: string,
  schema: TSchema,
  options?: { readonly optional?: boolean | undefined },
): v.InferOutput<TSchema> {
  const rawText = rawBodyText.trim();
  let rawJson: unknown;
  if (rawText === '') {
    if (!options?.optional) {
      throw new HttpError(400, 'INVALID_JSON', 'request body must not be empty');
    }
    rawJson = {};
  } else {
    try {
      rawJson = JSON.parse(rawText);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'malformed JSON body');
    }
  }

  const parsed = v.safeParse(schema, rawJson);
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_BODY', formatValibotIssues(parsed.issues));
  }
  return parsed.output;
}

/** True when `raw` is omitted/empty or a non-negative integer query value. */
export function isValidOptionalIntQuery(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return true;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 0;
}
