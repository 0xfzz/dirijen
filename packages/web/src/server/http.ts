/**
 * Tiny HTTP helpers — `node:http` only, no framework, no dependencies.
 *
 * This module knows nothing about harnesses. It moves bytes and turns failures
 * into the wire's error shape; every decision belongs to core.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

/** A failure with an HTTP status attached. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    hint?: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.headers = headers;
  }
}

/**
 * Core's error codes → HTTP status (ch. 7 §8.6: branch on `code`, never on the
 * message). Anything not listed is a 500, which is the honest answer for a bug.
 */
const STATUS_BY_CODE: Record<string, number> = {
  CONTRACT_MISMATCH: 500,
  ADAPTER_INVALID: 500,
  ADAPTER_NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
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

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body ?? null);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

export function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  contentType = 'text/plain; charset=utf-8',
): void {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function sendBytes(
  res: ServerResponse,
  status: number,
  bytes: Buffer,
  headers: Record<string, string>,
): void {
  res.writeHead(status, {
    'content-length': bytes.length,
    ...headers,
  });
  res.end(bytes);
}

export function sendNoContent(res: ServerResponse, status = 204): void {
  res.writeHead(status);
  res.end();
}

/**
 * One error shape for the whole wire. A core error is a plain `Error` with a
 * `code`; we map it rather than inventing a second taxonomy.
 */
export function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }

  if (error instanceof HttpError) {
    sendJson(res, error.status, {
      error: { code: error.code, message: error.message, hint: error.hint },
    });
    return;
  }

  const shaped = error as { code?: unknown; message?: unknown; hint?: unknown } | null;
  const code = typeof shaped?.code === 'string' ? shaped.code : 'INTERNAL';
  sendJson(res, STATUS_BY_CODE[code] ?? 500, {
    error: {
      code,
      message: typeof shaped?.message === 'string' ? shaped.message : 'internal error',
      hint: typeof shaped?.hint === 'string' ? shaped.hint : undefined,
    },
  });
}

/** A prompt or a rule set, not a file upload. */
const MAX_BODY_BYTES = 1 << 20;

export async function readBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) {
      throw new HttpError(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

export async function readJson<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const buf = await readBytes(req, MAX_BODY_BYTES);
  const raw = buf.toString('utf8').trim();
  if (raw === '') return {} as T;

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'request body is not valid JSON');
  }
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'INVALID_BODY', `'${field}' is required and must be a non-empty string`);
  }
  return value;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function optionalBool(value: unknown): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
}

/** Split a path into its decoded, non-empty segments. */
export function segments(pathname: string): string[] {
  return pathname
    .split('/')
    .filter((part) => part !== '')
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
}
