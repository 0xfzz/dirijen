/**
 * Server HTTP primitives shared between the kernel (`@dirijen/web`) and every
 * plugin that speaks `@dirijen/web-sdk/server`.
 *
 * These used to live inside `@dirijen/web`; moving them here is what lets a
 * plugin register a Hono route, parse a body, and raise a typed failure without
 * depending on the host's internals (dependency inversion). The host re-exports
 * every symbol below so its existing routes keep one canonical implementation.
 */

import type { DirijenErrorCode } from '@dirijen/protocol/adapter';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import * as v from 'valibot';

import { HttpError } from '../shared/http-error.ts';
import {
  declaredContentLengthExceeds,
  formatValibotIssues,
  isValidOptionalIntQuery,
  parseJsonBodyText,
} from './http-policy.ts';

export const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

export { HttpError };

/** Error codes raised by the wire itself, outside core's error-code union. */
export type WireErrorCode =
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
  | 'TIMEOUT'
  | 'PLUGIN_FAILED'
  | 'INTERNAL';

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
  PLUGIN_FAILED: 502,
  INTERNAL: 500,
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

/** Client-safe internal failure message shared by plugin apps and the host wire. */
export const WIRE_INTERNAL_ERROR_MESSAGE = 'internal server error';

export interface WireErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
  };
}

export interface WireErrorResponse {
  readonly status: ContentfulStatusCode;
  readonly body: WireErrorBody;
  readonly headers?: Record<string, string>;
}

/**
 * Serialize any thrown value into the host wire's client-safe error envelope.
 * Explicit `HttpError`s carry their own status/code/message; unknown values and
 * unexpected 5xx failures are masked as `500 INTERNAL`.
 */
export function toWireErrorResponse(error: unknown): WireErrorResponse {
  if (error instanceof HttpError) {
    const status = error.status >= 400 ? (error.status as ContentfulStatusCode) : 500;
    return {
      status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.hint !== undefined ? { hint: error.hint } : {}),
        },
      },
      ...(error.headers !== undefined ? { headers: error.headers } : {}),
    };
  }
  if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    const raw = 'message' in error && typeof error.message === 'string' ? error.message : 'request failed';
    const hint = 'hint' in error && typeof error.hint === 'string' ? error.hint : undefined;
    const status = statusForErrorCode(error.code);
    if (status >= 500) {
      return {
        status: 500,
        body: { error: { code: 'INTERNAL', message: WIRE_INTERNAL_ERROR_MESSAGE } },
      };
    }
    return {
      status,
      body: {
        error: {
          code: error.code,
          message: raw,
          ...(hint !== undefined ? { hint } : {}),
        },
      },
    };
  }
  return {
    status: 500,
    body: { error: { code: 'INTERNAL', message: WIRE_INTERNAL_ERROR_MESSAGE } },
  };
}

/** Envelope-only convenience helper over {@link toWireErrorResponse}. */
export function wireErrorBody(error: unknown): WireErrorBody {
  return toWireErrorResponse(error).body;
}

/**
 * Read raw request body bytes with an explicit upper bound so hostile payloads
 * trigger `413 BODY_TOO_LARGE` before buffering in full.
 */
export async function readBoundedRequestBytes(req: Request, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = req.headers.get('content-length');
  if (declaredContentLengthExceeds(contentLengthHeader, maxBytes))
    throw new HttpError(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);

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
  return parseJsonBodyText(buf.toString('utf8'), schema, options);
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
  if (!isValidOptionalIntQuery(raw)) {
    throw new HttpError(400, 'INVALID_QUERY', `'${field}' must be a non-negative integer`);
  }
  return Number(raw);
}
