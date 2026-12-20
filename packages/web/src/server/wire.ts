/**
 * Modular Hono HTTP + SSE wire layer over `@dirijen/protocol` (`Interface B` -> `Interface C`).
 *
 * Route implementations live under `src/server/routes/*.ts` as cohesive `WireModule`
 * plugins composed onto a single Hono app here, keeping transport concerns
 * (error serialization, `/api/*` routing, static SPA fallback, SSE framing,
 * bounded JSON/byte parsing, and Valibot validation) separated from endpoints.
 */

import { extname } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import type { CoordService } from '@dirijen/coordination';
import type { Dirijen } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type { Context } from 'hono';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type AuthService, createDisabledAuthService } from './auth.ts';
import type { ClientState } from './client-state.ts';
import { HttpError } from './http.ts';
import { LogBuffer } from './log-buffer.ts';
import type { PluginEventBus } from './plugins/events.ts';
import type { PluginManager } from './plugins/manager.ts';
import { DEFAULT_TURN_TIMEOUT_MS, statusForErrorCode, type WireModule, type WireServices } from './router.ts';
import { adapterRoutes } from './routes/adapters.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { attentionRoutes } from './routes/attention.ts';
import { authRoutes } from './routes/auth.ts';
import { bootstrapRoutes } from './routes/bootstrap.ts';
import { attachEventLogBridge, eventRoutes } from './routes/events.ts';
import { paneRoutes } from './routes/panes.ts';
import { policyRoutes } from './routes/policy.ts';
import { recallRoutes } from './routes/recall.ts';
import { sessionControlsRoutes } from './routes/session-controls.ts';
import { sessionFileRoutes } from './routes/session-files.ts';
import { sessionGitRoutes } from './routes/session-git.ts';
import { sessionMessageRoutes } from './routes/session-messages.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { systemRoutes } from './routes/system.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';
import type { PaneEventBus } from './state/pane-events.ts';
import { createStaticFetch } from './static.ts';

export type { WireModule, WireServices } from './router.ts';

export interface WireDeps {
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly logBuffer?: LogBuffer;
  readonly auth?: AuthService;
  readonly webRoot?: string;
  readonly version: string;
  readonly startedAt?: number;
  readonly cwd?: string;
  readonly turnTimeoutMs?: number;
  /** Optional server hook pipeline exposed to route modules. */
  readonly hooks?: WireServices['hooks'];
  /** Additional route plugins appended after the built-in wire modules. */
  readonly extraModules?: readonly WireModule[];
  /** Optional plugin manager, used to mount staged middleware before host routes. */
  readonly pluginManager?: PluginManager;
  /** Optional instance-scoped pane event bus (defaults to `clientState.paneEvents`). */
  readonly paneEvents?: PaneEventBus;
  /** Optional instance-scoped plugin event bus (defaults to `pluginManager.events`). */
  readonly pluginEvents?: PluginEventBus;
  /** Coordination primitives service for prompt target preparation and run routes. */
  readonly coordination?: CoordService;
  /** The harness control plane, when the host runs one. */
  readonly harnesses?: WireServices['harnesses'];
}

export const DEFAULT_WIRE_MODULES: readonly WireModule[] = [
  authRoutes,
  systemRoutes,
  bootstrapRoutes,
  adapterRoutes,
  workspaceRoutes,
  paneRoutes,
  attachmentRoutes,
  recallRoutes,
  sessionRoutes,
  sessionControlsRoutes,
  sessionMessageRoutes,
  sessionFileRoutes,
  sessionGitRoutes,
  attentionRoutes,
  policyRoutes,
  eventRoutes,
];

/** Opaque body for any error whose details must never reach a client. */
const INTERNAL_ERROR_MESSAGE = 'internal server error';
const SECURITY_HEADER_ENTRIES = Object.entries(SECURITY_RESPONSE_HEADERS);

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
/** JSON smaller than this is cheaper uncompressed (wire + CPU). */
const API_COMPRESS_MIN_BYTES = 1024;

/**
 * Remote-wire compression for JSON API responses: session lists, message
 * snapshots and the bootstrap payload dominated boot/session-open bytes on
 * 150–300 ms RTT links when sent identity. Negotiates Brotli then Gzip from
 * `Accept-Encoding`, only for `application/json` bodies ≥ 1 KB that are not
 * already encoded. SSE (`text/event-stream`) and every non-JSON surface are
 * untouched — streams must never be buffered or compressed. Compression is
 * async zlib so large snapshots never block the event loop synchronously.
 */
async function compressApiJsonResponse(c: Context): Promise<void> {
  if (c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return;
  const res = c.res;
  if (res.body === null) return;
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return;
  if (res.headers.get('content-encoding') !== null) return;
  const accept = (c.req.header('accept-encoding') ?? '').toLowerCase();
  const encoding = accept.includes('br') ? 'br' : accept.includes('gzip') ? 'gzip' : null;
  if (encoding === null) return;
  const declaredLength = res.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength < API_COMPRESS_MIN_BYTES) return;
  }

  // Clone before reading: the untouched response must survive when the
  // body turns out too small (or incompressible) to ship compressed.
  const raw = Buffer.from(await res.clone().arrayBuffer());
  if (raw.byteLength < API_COMPRESS_MIN_BYTES) return;
  const compressed =
    encoding === 'br'
      ? await brotliCompressAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
      : await gzipAsync(raw, { level: 6 });
  // Only ship the compressed form when it actually saves wire bytes.
  if (compressed.byteLength >= raw.byteLength) return;

  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.set('content-encoding', encoding);
  headers.set('content-length', String(compressed.byteLength));
  const vary = headers.get('vary');
  headers.set(
    'vary',
    vary === null || vary.includes('*') ? (vary ?? 'Accept-Encoding') : `${vary}, Accept-Encoding`,
  );
  const bytes: Uint8Array<ArrayBuffer> =
    compressed.buffer instanceof ArrayBuffer
      ? new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)
      : Uint8Array.from(compressed);
  c.res = new Response(bytes, { status: res.status, statusText: res.statusText, headers });
}

interface ErrorShape {
  status: ContentfulStatusCode;
  code: string;
  message: string;
  /**
   * Full server-side detail (raw message, absolute paths, identifiers). Logged
   * to `logBuffer` by `onError`, never serialized into the response body.
   */
  detail: string;
  hint?: string;
  headers?: Record<string, string>;
}

function rawErrorMessage(err: unknown): string {
  return errorMessage(err);
}

/**
 * Serialize any thrown value into a client-safe shape.
 *
 * Deliberate `HttpError`s carry their own status and caller-facing message.
 * Anything else is an internal failure: only failures with a code that maps to
 * a real (non-500) status keep their message, so a Node filesystem/`spawn`/
 * SQLite error can never echo a raw message or absolute path to a client.
 */
function extractErrorShape(err: unknown): ErrorShape {
  if (err instanceof HttpError) {
    return {
      status: err.status as ContentfulStatusCode,
      code: err.code,
      message: err.message,
      detail: err.message,
      ...(err.hint !== undefined ? { hint: err.hint } : {}),
      ...(err.headers !== undefined ? { headers: err.headers } : {}),
    };
  }
  if (err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    const raw = 'message' in err && typeof err.message === 'string' ? err.message : 'request failed';
    const hint = 'hint' in err && typeof err.hint === 'string' ? err.hint : undefined;
    const status = statusForErrorCode(err.code);
    if (status >= 500) {
      return {
        status: 500,
        code: 'INTERNAL',
        message: INTERNAL_ERROR_MESSAGE,
        detail: `${err.code}: ${raw}`,
      };
    }
    return { status, code: err.code, message: raw, detail: raw, ...(hint !== undefined ? { hint } : {}) };
  }
  return {
    status: 500,
    code: 'INTERNAL',
    message: INTERNAL_ERROR_MESSAGE,
    detail: rawErrorMessage(err),
  };
}

function isSpaFallbackCandidate(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('\0') || decoded.includes('..')) return false;
  return extname(decoded) === '';
}

/** Build the Hono application for `Interface C` routes (useful for direct app tests or node wrapping). */
export function createWireApp(deps: WireDeps): { app: Hono; dispose: () => Promise<void> } {
  const logBuffer = deps.logBuffer ?? new LogBuffer();
  const auth = deps.auth ?? createDisabledAuthService();
  const paneEvents = deps.paneEvents ?? deps.clientState.paneEvents;
  const pluginEvents = deps.pluginEvents ?? deps.pluginManager?.events;
  const services: WireServices = {
    dirijen: deps.dirijen,
    clientState: deps.clientState,
    logBuffer,
    auth,
    version: deps.version,
    startedAt: deps.startedAt ?? Date.now(),
    cwd: deps.cwd ?? process.cwd(),
    defaultTurnTimeoutMs: deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
    ...(deps.hooks !== undefined ? { hooks: deps.hooks } : {}),
    ...(paneEvents !== undefined ? { paneEvents } : {}),
    ...(pluginEvents !== undefined ? { pluginEvents } : {}),
    ...(deps.coordination !== undefined ? { coordination: deps.coordination } : {}),
    ...(deps.harnesses !== undefined ? { harnesses: deps.harnesses } : {}),
  };

  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    for (const [name, value] of SECURITY_HEADER_ENTRIES) {
      c.header(name, value);
    }
    // API responses are not cacheable, EXCEPT where a route sets its own policy
    // deliberately (harness icons use `no-cache` + an ETag so an edited mark
    // revalidates instead of being frozen in the browser).
    if (c.req.path.startsWith('/api/') && c.res.headers.get('cache-control') === null) {
      c.header('cache-control', 'no-store');
    }
    await compressApiJsonResponse(c);
  });

  app.use('/api/*', auth.middleware());
  deps.pluginManager?.mountMiddleware?.(app);
  deps.pluginManager?.mountOverrideRoutes?.(app);

  app.onError((err, c) => {
    const shaped = extractErrorShape(err);
    for (const [name, value] of SECURITY_HEADER_ENTRIES) {
      c.header(name, value);
    }
    c.header('cache-control', 'no-store');
    if (shaped.headers) {
      for (const [name, value] of Object.entries(shaped.headers)) {
        c.header(name, value);
      }
    }
    if (shaped.status >= 400) {
      logBuffer.push({
        level: shaped.status >= 500 ? 'error' : 'warn',
        source: 'web',
        message: `${c.req.method} ${c.req.path} -> ${shaped.status} ${shaped.code}: ${shaped.detail}`,
        data: { code: shaped.code, status: shaped.status },
      });
    }
    return c.json(
      {
        error: {
          code: shaped.code,
          message: shaped.message,
          ...(shaped.hint !== undefined ? { hint: shaped.hint } : {}),
        },
      },
      shaped.status,
    );
  });

  app.notFound((c) => {
    const message = `no route for ${c.req.method} ${c.req.path}`;
    logBuffer.push({
      level: 'warn',
      source: 'web',
      message: `${c.req.method} ${c.req.path} -> 404 NOT_FOUND`,
      data: { code: 'NOT_FOUND', status: 404 },
    });
    return c.json({ error: { code: 'NOT_FOUND', message } }, 404);
  });

  for (const mod of [...DEFAULT_WIRE_MODULES, ...(deps.extraModules ?? [])]) {
    mod.register(app, services);
  }

  const detachLogBridge = attachEventLogBridge(deps.dirijen, logBuffer, deps.hooks);
  return { app, dispose: detachLogBridge };
}

export interface FetchWire {
  fetch(req: Request, env?: Record<string, unknown>): Promise<Response>;
  dispose(): Promise<void>;
}

/** Create a runtime-neutral Web Fetch handler backed by the modular Hono router + optional static asset root. */
export function createFetchWire(deps: WireDeps): FetchWire {
  const { app, dispose } = createWireApp(deps);
  const staticFetch = deps.webRoot ? createStaticFetch(deps.webRoot) : null;

  return {
    async fetch(req: Request, env?: Record<string, unknown>): Promise<Response> {
      if (staticFetch) {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        if (!pathname.startsWith('/api/')) {
          const hit = await staticFetch(req, pathname);
          if (hit) return hit;
          if ((req.method === 'GET' || req.method === 'HEAD') && isSpaFallbackCandidate(pathname)) {
            const fallback = await staticFetch(req, '/index.html');
            if (fallback) return fallback;
          }
          return new Response(req.method === 'HEAD' ? null : 'not found', {
            status: 404,
            headers: {
              ...SECURITY_RESPONSE_HEADERS,
              'content-type': 'text/plain; charset=utf-8',
              // A missing asset is transient by nature (mid-rebuild race,
              // just-deployed version skew): never let a proxy/edge cache
              // pin this 404 — the same URL must recover the moment the
              // asset exists, not hours later when the edge TTL expires.
              'cache-control': 'no-store',
            },
          });
        }
      }
      return app.fetch(req, env);
    },
    dispose,
  };
}
