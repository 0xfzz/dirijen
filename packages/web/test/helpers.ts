/**
 * Test helpers.
 *
 * The wire tests boot a REAL server with a REAL core instance and talk to it over
 * real HTTP — no mocks. The only substitution is the harness: `test/fixtures`
 * speaks the same NDJSON convention a real CLI does, so the suite needs no
 * installed binary and no API key.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecAdapterSpec } from '@dirijen/exec';
import { type Running, type StartOptions, startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import { demoSpec } from './fixtures/spec.ts';

export interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export interface Booted {
  server: Running;
  stateDir: string;
  accessToken?: string;
  refreshToken?: string;
  call<T = any>(path: string, init?: RequestInit): Promise<Reply<T>>;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  dispose(): Promise<void>;
}

export interface BootOptions {
  /** Defaults to the fixture harness with no permission ask (fast, quiet). */
  spec?: ExecAdapterSpec;
  /** More than one harness, e.g. two behaviours side by side. Wins over `spec`. */
  specs?: ExecAdapterSpec[];
  /** Override the default wrappers (pass empty arrays to run fixture specs alone). */
  wrappers?: StartOptions['wrappers'];
  /** Enable auth with this passphrase (logs in cleanly so `call`/`fetch` hold a bearer JWT). */
  password?: string;
  /** Backwards alias for `password`. */
  token?: string;
  auth?: StartOptions['auth'];
  trustProxy?: boolean;
  /** Explicitly opt out of auth (defaults to `true` when neither `password` nor `token` is passed). */
  noAuth?: boolean;
  /** Reuse a state directory (a restart). The caller then owns its cleanup. */
  stateDir?: string;
  turnTimeoutMs?: number;
  historyLimit?: number;
  pluginSources?: StartOptions['pluginSources'];
  safeMode?: boolean;
  /** Opt in to the process stderr tap (used by log-buffer HTTP test). */
  tapStderr?: boolean;
}

export async function boot(options: BootOptions = {}): Promise<Booted> {
  const owned = options.stateDir === undefined;
  const stateDir = options.stateDir ?? (await mkdtemp(join(tmpdir(), 'dirijen-web-test-')));
  const spec = options.spec ?? demoSpec({ fast: true, noPermission: true });
  const passphrase = options.password ?? options.token;
  const noAuth = options.noAuth ?? passphrase === undefined;

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    turnTimeoutMs: options.turnTimeoutMs ?? 10_000,
    ...(options.historyLimit !== undefined ? { historyLimit: options.historyLimit } : {}),
    ...(options.wrappers === undefined ? {} : { wrappers: options.wrappers }),
    adapterSpecs: options.specs ?? [spec],
    ...(passphrase !== undefined ? { password: passphrase } : {}),
    ...(options.auth ? { auth: options.auth } : {}),
    ...(options.trustProxy ? { trustProxy: true } : {}),
    ...(noAuth ? { noAuth: true } : {}),
    pluginSources: options.pluginSources ?? [],
    ...(options.safeMode !== undefined ? { safeMode: options.safeMode } : {}),
    ...(options.tapStderr === true ? { tapStderr: true } : {}),
  });

  let accessToken: string | undefined;
  let refreshToken: string | undefined;
  if (!noAuth && passphrase !== undefined) {
    const loginRes = await fetch(`${server.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: passphrase, tokenDelivery: 'json' }),
    });
    if (loginRes.ok) {
      const issued = (await loginRes.json()) as { accessToken: string; refreshToken: string };
      accessToken = issued.accessToken;
      refreshToken = issued.refreshToken;
    }
  }

  const doFetch = (path: string, init: RequestInit = {}): Promise<Response> => {
    const auth: Record<string, string> = accessToken ? { authorization: `Bearer ${accessToken}` } : {};
    return fetch(`${server.url}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...auth, ...(init.headers ?? {}) },
    });
  };

  return {
    server,
    stateDir,
    ...(accessToken ? { accessToken } : {}),
    ...(refreshToken ? { refreshToken } : {}),
    fetch: doFetch,
    async call<T = any>(path: string, init: RequestInit = {}): Promise<Reply<T>> {
      const res = await doFetch(path, init);
      const text = await res.text();
      let body: any = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: res.status, body: body as T, headers: res.headers };
    },
    async dispose() {
      await server.close();
      // On Windows, SQLite WAL files can stay briefly locked right after close.
      if (owned) await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

export const post = (body: unknown): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
});

const defaultWorkspaceCache = new WeakMap<Booted, Promise<string>>();

/** Create (or reuse) a workspace for tests calling `POST /api/sessions`. */
export async function ensureTestWorkspace(booted: Booted, name = 'Default'): Promise<string> {
  if (name === 'Default') {
    let pending = defaultWorkspaceCache.get(booted);
    if (!pending) {
      pending = (async () => {
        const list = await booted.call<Array<{ id: string }>>('/api/workspaces');
        if (list.status === 200 && Array.isArray(list.body) && list.body[0]?.id) {
          return list.body[0].id;
        }
        const created = await booted.call<{ id: string }>('/api/workspaces', post({ name }));
        return created.body.id;
      })();
      defaultWorkspaceCache.set(booted, pending);
    }
    return pending;
  }
  const created = await booted.call<{ id: string }>('/api/workspaces', post({ name }));
  return created.body.id;
}

/** Create a session inside a test workspace (`Default` if `workspaceId` omitted). */
export async function createTestSession(
  booted: Booted,
  body: Record<string, unknown> = {},
): Promise<Reply<any>> {
  const workspaceId =
    typeof body['workspaceId'] === 'string' ? body['workspaceId'] : await ensureTestWorkspace(booted);
  return booted.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd(), ...body, workspaceId }));
}

/** A live SSE subscriber that the test can wait on. */
export interface Subscription {
  items: any[];
  waitFor(predicate: (item: any) => boolean, timeoutMs?: number): Promise<any>;
  close(): void;
}

export function subscribe(baseUrl: string, query = 'backfill=0', token?: string): Subscription {
  const controller = new AbortController();
  const items: any[] = [];

  const pump = (async () => {
    const res = await fetch(`${baseUrl}/api/events?${query}`, {
      signal: controller.signal,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
    if (!res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let cut = buffer.indexOf('\n\n');
      while (cut >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        if (data) {
          try {
            items.push(JSON.parse(data));
          } catch {
            /* ignore a malformed frame */
          }
        }
        cut = buffer.indexOf('\n\n');
      }
    }
  })().catch(() => {
    /* aborted on close */
  });

  return {
    items,
    async waitFor(predicate, timeoutMs = 8000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const hit = items.find(predicate);
        if (hit) return hit;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const seen = items.map((item) => item.event?.type).join(', ');
      throw new Error(`timed out waiting for an event; saw: ${seen || '(none)'}`);
    },
    close() {
      controller.abort();
      void pump;
    },
  };
}

/** Poll a session until it reaches one of `states`. */
export async function waitForState(
  booted: Booted,
  id: string,
  states: string[],
  timeoutMs = 10_000,
): Promise<any> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const reply = await booted.call(`/api/sessions/${id}`);
    if (states.includes(reply.body?.state)) return reply.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`session ${id} never reached ${states.join('|')}`);
}
