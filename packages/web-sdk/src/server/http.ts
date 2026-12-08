/**
 * Server HTTP primitives shared between the kernel (`@dirijen/web`) and every
 * plugin that speaks `@dirijen/web-sdk/server`.
 *
 * These used to live inside `@dirijen/web`; moving them here is what lets a
 * plugin register a Hono route, parse a body, and raise a typed failure without
 * depending on the host's internals (dependency inversion). The host re-exports
 * every symbol below so its existing routes keep one canonical implementation.
 */

import type { DirijenErrorCode } from '@dirijen/core/adapter';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import * as v from 'valibot';

import { HttpError } from '../shared/http-error.ts';

export const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

export { HttpError };

/** Error codes raised by the wire itself, outside core's error-code union. */
type WireErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_BODY'
  | 'INVALID_QUERY'
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'CSRF_REJECTED'
  | 'OUTSIDE_ROOT'
  | 'NOT_FOUND'
  | 'PANE_NOT_FOUND'
  | 'WORKSPACE_NOT_FOUND'
  | 'CONFLICT'
  | 'BODY_TOO_LARGE'
  | 'TIMEOUT';

/** Exhaustive by type: a new core code fails the build until it has a status. */
const CORE_STATUS: Record<DirijenErrorCode, ContentfulStatusCode> = {
  CONTRACT_MISMATCH: 500,
  ADAPTER_NOT_FOUND: 404,
  ADAPTER_INVALID: 500,
  SESSION_NOT_FOUND: 404,
  INVALID_STATE: 409,
  POLICY_REQUIRED: 400,
  ATTENTION_INVALID: 400,
  ADAPTER_FAILED: 502,
  STATE_LOCKED: 409,
  MODEL_UNSUPPORTED: 400,
  MODEL_UNKNOWN: 400,
  MODEL_REJECTED: 400,
};

const WIRE_STATUS: Record<WireErrorCode, ContentfulStatusCode> = {
  INVALID_JSON: 400,
  INVALID_BODY: 400,
  INVALID_QUERY: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  CSRF_REJECTED: 403,
  OUTSIDE_ROOT: 403,
  NOT_FOUND: 404,
  PANE_NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
  CONFLICT: 409,
  BODY_TOO_LARGE: 413,
  TIMEOUT: 504,
};

const STATUS_BY_CODE = { ...WIRE_STATUS, ...CORE_STATUS } satisfies Record<
  WireErrorCode | DirijenErrorCode,
  ContentfulStatusCode
>;

function isErrorCode(code: string): code is WireErrorCode | DirijenErrorCode {
  return code in STATUS_BY_CODE;
}

/** Branch on `code`, never on the message; unknown codes are an honest 500. */
export function statusForErrorCode(code: string): ContentfulStatusCode {
  return isErrorCode(code) ? STATUS_BY_CODE[code] : 500;
}

function formatValibotIssues(issues: [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]]): string {
  const first = issues[0];
  const path = first.path?.map((part) => String(part.key)).join('.');
  return path ? `${path}: ${first.message}` : first.message;
}

/**
 * Read raw request body bytes with an explicit upper bound so hostile payloads
 * trigger `413 BODY_TOO_LARGE` before buffering in full.
 */
export async function readBoundedRequestBytes(req: Request, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpError(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);
    }
  }

  const stream = req.body;
  if (stream === null) return Buffer.alloc(0);

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

/**
 * Parse and Valibot-validate a JSON request body. Throws `413 BODY_TOO_LARGE`,
 * `400 INVALID_JSON`, or `400 INVALID_BODY` cleanly.
 */
export async function parseJsonBody<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  c: Context,
  schema: TSchema,
  options?: { readonly optional?: boolean; readonly maxBytes?: number },
): Promise<v.InferOutput<TSchema>> {
  const buf = await readBoundedRequestBytes(c.req.raw, options?.maxBytes ?? DEFAULT_MAX_JSON_BYTES);
  const rawText = buf.toString('utf8').trim();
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

/** Parse and Valibot-validate URL query parameters (`Record<string, string>`). */
export function parseQuery<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  c: Context,
  schema: TSchema,
): v.InferOutput<TSchema> {
  const parsed = v.safeParse(schema, c.req.query());
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_QUERY', formatValibotIssues(parsed.issues));
  }
  return parsed.output;
}

/** Parse an optional integer query string, returning `undefined` when omitted. */
export function parseOptionalIntQuery(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    throw new HttpError(400, 'INVALID_QUERY', `'${field}' must be a non-negative integer`);
  }
  return num;
}
