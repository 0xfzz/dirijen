/**
 * Modular Hono HTTP + SSE wire layer over `@dirijen/core` (`Interface B` -> `Interface C`).
 *
 * Route implementations live under `src/server/routes/*.ts` as cohesive `WireModule`
 * plugins composed onto a single Hono app here, keeping transport concerns
 * (error serialization, `/api/*` routing, static SPA fallback, SSE framing,
 * bounded JSON/byte parsing, and Valibot validation) separated from endpoints.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import type { Dirijen } from '@dirijen/core';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type AuthService, createDisabledAuthService } from './auth.ts';
import type { ClientState } from './client-state.ts';
import { HttpError } from './http.ts';
import { LogBuffer } from './log-buffer.ts';
import { DEFAULT_TURN_TIMEOUT_MS, statusForErrorCode, type WireModule, type WireServices } from './router.ts';
import { adapterRoutes } from './routes/adapters.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { attentionRoutes } from './routes/attention.ts';
import { authRoutes } from './routes/auth.ts';
import { attachEventLogBridge, eventRoutes } from './routes/events.ts';
import { policyRoutes } from './routes/policy.ts';
import { sessionFileRoutes } from './routes/session-files.ts';
import { sessionGitRoutes } from './routes/session-git.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { systemRoutes } from './routes/system.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';
import { createStatic } from './static.ts';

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
  /** Additional route plugins appended after the built-in wire modules. */
  readonly extraModules?: readonly WireModule[];
}

export const DEFAULT_WIRE_MODULES: readonly WireModule[] = [
  authRoutes,
  systemRoutes,
  adapterRoutes,
  workspaceRoutes,
  attachmentRoutes,
  sessionRoutes,
  sessionFileRoutes,
  sessionGitRoutes,
  attentionRoutes,
  policyRoutes,
  eventRoutes,
];

function extractErrorShape(err: unknown): {
  status: ContentfulStatusCode;
  code: string;
  message: string;
  hint?: string;
  headers?: Record<string, string>;
} {
  if (err instanceof HttpError) {
    return {
      status: err.status as ContentfulStatusCode,
      code: err.code,
      message: err.message,
      ...(err.hint !== undefined ? { hint: err.hint } : {}),
      ...(err.headers !== undefined ? { headers: err.headers } : {}),
    };
  }
  if (err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    const message = 'message' in err && typeof err.message === 'string' ? err.message : 'request failed';
    const hint = 'hint' in err && typeof err.hint === 'string' ? err.hint : undefined;
    return {
      status: statusForErrorCode(err.code),
      code: err.code,
      message,
      ...(hint !== undefined ? { hint } : {}),
    };
  }
  return {
    status: 500,
    code: 'INTERNAL',
    message: err instanceof Error ? err.message : String(err),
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
export function createWireApp(deps: WireDeps): { app: Hono; dispose: () => void } {
  const logBuffer = deps.logBuffer ?? new LogBuffer();
  const auth = deps.auth ?? createDisabledAuthService();
  const services: WireServices = {
    dirijen: deps.dirijen,
    clientState: deps.clientState,
    logBuffer,
    auth,
    version: deps.version,
    startedAt: deps.startedAt ?? Date.now(),
    cwd: deps.cwd ?? process.cwd(),
    defaultTurnTimeoutMs: deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
  };

  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
      c.header(name, value);
    }
    if (c.req.path.startsWith('/api/')) {
      c.header('cache-control', 'no-store');
    }
  });

  app.use('/api/*', auth.middleware());

  app.onError((err, c) => {
    const shaped = extractErrorShape(err);
    for (const [name, value] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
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
        message: `${c.req.method} ${c.req.path} -> ${shaped.status} ${shaped.code}: ${shaped.message}`,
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

  const detachLogBridge = attachEventLogBridge(deps.dirijen, logBuffer);
  return { app, dispose: detachLogBridge };
}

export type WireHandler = ((req: IncomingMessage, res: ServerResponse) => Promise<void> | void) & {
  dispose?: () => void;
};

/** Create a Node HTTP request handler backed by the modular Hono router + optional static asset root. */
export function createWire(deps: WireDeps): WireHandler {
  const { app, dispose } = createWireApp(deps);
  const staticServe = deps.webRoot ? createStatic(deps.webRoot) : null;
  const listener = getRequestListener(app.fetch);

  const handler: WireHandler = async (req, res) => {
    if (staticServe && req.url) {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (!pathname.startsWith('/api/')) {
        if (await staticServe(req, res, pathname)) return;
        if (
          (req.method === 'GET' || req.method === 'HEAD') &&
          isSpaFallbackCandidate(pathname) &&
          (await staticServe(req, res, '/index.html'))
        ) {
          return;
        }
        res.writeHead(404, {
          ...SECURITY_RESPONSE_HEADERS,
          'content-type': 'text/plain; charset=utf-8',
        });
        res.end('not found');
        return;
      }
    }
    return listener(req, res);
  };
  handler.dispose = dispose;
  return handler;
}
