/**
 * Shared Hono router primitives, Valibot request parsers, SSE stream adapter,
 * and plugin contract (`WireModule`) for the modular HTTP wire layer.
 */

import { stat } from 'node:fs/promises';
import type { Dirijen } from '@dirijen/core';
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import * as v from 'valibot';
import type { GitPanelScope } from '../shared/git-types.ts';
import type { AuthService } from './auth.ts';
import type { ClientState } from './client-state.ts';
import { HttpError } from './http.ts';
import type { LogBuffer } from './log-buffer.ts';

export const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;
export const DEFAULT_TURN_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_SSE_KEEPALIVE_MS = 15_000;

export interface WireServices {
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly logBuffer: LogBuffer;
  readonly auth: AuthService;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  readonly defaultTurnTimeoutMs: number;
}

export interface WireModule {
  readonly name: string;
  register(app: Hono, services: WireServices): void;
}

function formatValibotIssues(issues: [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]]): string {
  const first = issues[0];
  const path = first.path?.map((part) => String(part.key)).join('.');
  return path ? `${path}: ${first.message}` : first.message;
}

/**
 * Read raw request body bytes with an explicit upper bound so hostile
 * payloads trigger `413 BODY_TOO_LARGE` before buffering in full.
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

/** Shared status-code mapping matching `http.ts` `STATUS_BY_CODE`. */
export function statusForErrorCode(code: string): ContentfulStatusCode {
  switch (code) {
    case 'INVALID_JSON':
    case 'INVALID_BODY':
    case 'INVALID_QUERY':
    case 'BAD_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
    case 'OUTSIDE_ROOT':
      return 403;
    case 'NOT_FOUND':
    case 'SESSION_NOT_FOUND':
    case 'ADAPTER_NOT_FOUND':
    case 'WORKSPACE_NOT_FOUND':
    case 'ATTENTION_INVALID':
      return 404;
    case 'INVALID_STATE':
    case 'CONFLICT':
      return 409;
    case 'BODY_TOO_LARGE':
      return 413;
    case 'TIMEOUT':
      return 504;
    default:
      return 500;
  }
}

/** Assert `dirPath` exists on disk and is a directory (`400 INVALID_BODY` otherwise). */
export async function requireDirectory(dirPath: string): Promise<void> {
  const trimmed = dirPath.trim();
  if (trimmed === '' || trimmed.includes('\0')) {
    throw new HttpError(400, 'INVALID_BODY', 'directory path must be a non-empty string');
  }
  const info = await stat(trimmed).catch(() => null);
  if (!info?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `directory does not exist: ${trimmed}`);
  }
}

/** Validate `git` panel scope query parameters (`mode=uncommitted|commit` + optional `commit`). */
export function parseGitScopeQuery(
  sessionId: string,
  modeRaw: string | undefined,
  commitRaw: string | undefined,
): GitPanelScope {
  const mode = modeRaw ?? 'uncommitted';
  if (mode !== 'uncommitted' && mode !== 'commit') {
    throw new HttpError(400, 'INVALID_BODY', "git scope 'mode' must be 'uncommitted' or 'commit'");
  }
  if (mode === 'commit') {
    if (commitRaw === undefined || commitRaw.trim() === '') {
      throw new HttpError(400, 'INVALID_BODY', "git scope 'commit' is required when mode=commit");
    }
    return { sessionId, mode: 'commit', commit: commitRaw.trim() };
  }
  return { sessionId, mode: 'uncommitted' };
}

/**
 * Shared SSE streaming adapter over Hono's `streamSSE`.
 * Runs `connect`, keeps the connection open with periodic comment heartbeats
 * until the client aborts, and guarantees serialized writes and cleanup.
 */
export function createSseResponse(
  c: Context,
  connect: (api: {
    sendFrame: (payload: unknown, id?: string) => void;
    sendComment: (text: string) => void;
  }) => Promise<() => void>,
): Response {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let writeChain = Promise.resolve();

    const enqueue = (fn: () => Promise<unknown>): void => {
      if (closed) return;
      writeChain = writeChain
        .then(async () => {
          await fn();
        })
        .catch(() => {});
    };

    const sendFrame = (payload: unknown, id?: string): void => {
      const data = JSON.stringify(payload);
      enqueue(() => stream.writeSSE(id !== undefined ? { id, data } : { data }));
    };

    const sendComment = (text: string): void => {
      enqueue(() => stream.write(`: ${text}\n\n`));
    };

    let cleanup: (() => void) | undefined;

    await new Promise<void>((resolveDone) => {
      let timer: ReturnType<typeof setInterval> | undefined;

      const finish = (): void => {
        if (closed) return;
        closed = true;
        if (timer !== undefined) clearInterval(timer);
        cleanup?.();
        cleanup = undefined;
        resolveDone();
      };

      stream.onAbort(finish);

      void (async () => {
        try {
          cleanup = await connect({ sendFrame, sendComment });
          if (closed) {
            cleanup();
            cleanup = undefined;
            return;
          }
          sendComment('live');
          timer = setInterval(() => {
            sendComment('ping');
          }, DEFAULT_SSE_KEEPALIVE_MS);
        } catch {
          finish();
        }
      })();
    });
  });
}
