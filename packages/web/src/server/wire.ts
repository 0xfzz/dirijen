/**
 * The wire API (C) — a **mechanical** 1:1 mapping of core's interface B.
 *
 * Nothing here decides anything about harnesses. Every route is one core call,
 * its argument, and its result; the moment a route would need real logic, that
 * logic belongs in `@dirijen/core` (PRD ch. 7 R2). That is why this file is a
 * table rather than a layer.
 *
 * | B (core)                                            | C (this file)                                       |
 * |-----------------------------------------------------|-----------------------------------------------------|
 * | `adapters.list()` / `get()` / `models()`            | `GET /api/adapters[/:id[/models]]`                  |
 * | `adapters.login()` / `listNative()`                 | `POST /api/adapters/:id/login`, `GET .../native`    |
 * | `workspaces.list()` / `get()` / `create()`          | `GET`, `POST /api/workspaces[/:id]`                 |
 * | `sessions.list()` / `get()` / `create()`            | `GET`, `POST /api/sessions`                         |
 * | `sessions.resumeLatest()`                           | `POST /api/sessions/resume-latest`                  |
 * | `sessions.prompt()` (`onBusy`, `effort`)            | `POST /api/sessions/:id/prompt`                     |
 * | `sessions.interrupt()` / `steer()` / `resume()`     | `POST /api/sessions/:id/<verb>`                     |
 * | `sessions.setModel()` / `setMode()` / `setConfig()` | `POST /api/sessions/:id/{model,mode,config}`        |
 * | `sessions.rename()` / `archive()`                   | `POST /api/sessions/:id/{rename,archive}`           |
 * | `sessions.fork()` / `compact()` / `rollback()`      | `POST /api/sessions/:id/{fork,compact,rollback}`    |
 * | `sessions.commands()` / `shell()` / `stopTask()`    | `GET .../commands`, `POST .../shell`, `.../tasks/:taskId/stop` |
 * | `sessions.close()` / `delete()`                     | `POST /api/sessions/:id/close`, `DELETE /api/sessions/:id` |
 * | `sessions.messages()` / `export()` / `seen()`       | `GET /api/sessions/:id/{messages,export}`, `POST .../seen` |
 * | `sessions.nativeHistory()`                          | `GET /api/sessions/:id/history`                     |
 * | `sessions.importNative()`                           | `POST /api/sessions/resume-native`                  |
 * | `attention.list()` / `answer()`                     | `GET /api/attention`, `POST .../answer`             |
 * | `policy.explain()` / `add()` / `load()`             | `POST /api/policy[...]`                             |
 * | `events.subscribe()` / `history()`                  | `GET /api/events` (SSE)                             |
 *
 * Not mapped, on purpose: `events.agentHistory()` (a `RunResult` helper a browser does not
 * need) and `adapters.register()` (a server installs its adapters at startup, never over HTTP).
 *
 * One deliberate departure from "await the core call", because a browser is a
 * **slow, interactive** consumer and `core` is not: `prompt` responds `202` as soon
 * as the turn *starts*. A turn that asks for permission legitimately blocks for
 * minutes; an HTTP request must not. Progress is delivered on the SSE stream, which
 * is the API (ch. 9 §9.3). The route asks core for exactly that with `await: false`
 * — it is core's own semantics, not something the wire invents.
 *
 * `events` needs no such shim: `history()` and `subscribe()` yield the same
 * `StreamItem`, so the wire backfills then follows and the client sees one ordered
 * stream with no gap, no duplicate, and no translation.
 */

import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AttentionOutcome,
  AttentionRequest,
  Dirijen,
  PolicyIntent,
  PromptOpts,
  Session,
  StreamItem,
  Turn,
} from '@dirijen/core';
import { type ClientState, decorateAdapterInfo, readPolicyRulesFile } from './client-state.ts';
import {
  HttpError,
  optionalBool,
  optionalString,
  readJson,
  requireString,
  segments,
  sendError,
  sendJson,
  sendNoContent,
  sendText,
} from './http.ts';
import { LogBuffer, type LogQuery } from './log-buffer.ts';
import { createStatic } from './static.ts';
import { toMarkdown } from './transcript-markdown.ts';

export interface WireDeps {
  dirijen: Dirijen;
  clientState: ClientState;
  logBuffer?: LogBuffer;
  /** Absolute path of `public/`. */
  webRoot: string;
  version: string;
  startedAt: number;
  /** A turn that asks and is never answered must not hang forever. */
  turnTimeoutMs: number;
}

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
}

type Handler = (ctx: Ctx) => Promise<void>;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

/** `POST /api/sessions/:id/prompt` → `{ method, parts }`, matched segment by segment. */
function route(method: string, path: string, handler: Handler): Route {
  return { method, parts: segments(path), handler };
}

function match(
  routes: Route[],
  method: string,
  path: string,
): { handler: Handler; params: Record<string, string> } | null {
  const actual = segments(path);
  for (const candidate of routes) {
    if (candidate.method !== method) continue;
    if (candidate.parts.length !== actual.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < candidate.parts.length; i += 1) {
      const want = candidate.parts[i] as string;
      const got = actual[i] as string;
      if (want.startsWith(':')) params[want.slice(1)] = got;
      else if (want !== got) {
        ok = false;
        break;
      }
    }
    if (ok) return { handler: candidate.handler, params };
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Accept either a full `AttentionOutcome` or the convenient shorthand a button
 * sends (`{ optionId }`). Validating here keeps core's contract exact.
 */
function toOutcome(body: Record<string, unknown>): AttentionOutcome {
  const type = body.type;

  if (typeof body.optionId === 'string' && type === undefined) {
    return { type: 'selected', optionId: body.optionId };
  }
  if (isRecord(body.answers) && type === undefined) {
    return { type: 'answers', values: body.answers as Record<string, string | string[]> };
  }

  switch (type) {
    case 'selected': {
      const optionId = requireString(body.optionId, 'optionId');
      return { type: 'selected', optionId };
    }
    case 'answers':
      return { type: 'answers', values: (body.values ?? {}) as Record<string, string | string[]> };
    case 'submitted':
      return { type: 'submitted', values: (body.values ?? {}) as Record<string, unknown> };
    case 'approved':
    case 'rejected':
    case 'cancelled':
    case 'timed_out':
    case 'deferred':
      return { type };
    default:
      throw new HttpError(
        400,
        'INVALID_BODY',
        "'type' must be one of selected|answers|submitted|approved|rejected|cancelled|timed_out|deferred, or pass 'optionId'",
      );
  }
}

/** Percent-decode a path, defensively: a bad escape must not throw here. */
function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/** The no-answer policies core accepts, as one list, so the wire and core cannot drift. */
type NoAnswer = 'deny' | 'cancel' | 'defer' | 'allow_once';
const NO_ANSWER: readonly NoAnswer[] = ['deny', 'cancel', 'defer', 'allow_once'];

function parseNoAnswer(value: string | undefined): NoAnswer | undefined {
  if (value === undefined) return undefined;
  if ((NO_ANSWER as readonly string[]).includes(value)) return value as NoAnswer;
  throw new HttpError(400, 'INVALID_BODY', "'onNoAnswer' must be deny|cancel|defer|allow_once");
}

type OnBusy = NonNullable<PromptOpts['onBusy']>;
const ON_BUSY: readonly OnBusy[] = ['reject', 'queue', 'steer'];

function parseOnBusy(value: unknown): OnBusy | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && (ON_BUSY as readonly string[]).includes(value)) return value as OnBusy;
  throw new HttpError(400, 'INVALID_BODY', "'onBusy' must be reject|queue|steer");
}

/** `null` clears a value (core's "back to the harness default"); a string sets it. */
function nullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  return requireString(value, field);
}

/** A session in these states has a turn in flight, so a `queue` waits behind it. */
const BUSY_STATES = new Set<string>(['starting', 'working', 'blocked']);

async function requireDirectory(cwd: string): Promise<void> {
  const info = await stat(cwd).catch(() => null);
  if (!info?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `'cwd' is not a directory: ${cwd}`);
  }
}

export function createWire(deps: WireDeps) {
  const { dirijen, clientState } = deps;
  const logBuffer = deps.logBuffer ?? new LogBuffer();
  const serveStatic = createStatic(deps.webRoot);

  // --- events (SSE) ---------------------------------------------------------

  /**
   * Backfill, then follow. `history()` and `subscribe()` yield the same
   * `StreamItem`s, so a reconnect replays exactly what it missed — runtime items
   * included, which is what lets a client rebuild the session and not just the
   * thread.
   */
  const streamEvents: Handler = async ({ req, res, query }) => {
    const sessionId = optionalString(query.get('sessionId'));
    // EventSource reconnects carrying `Last-Event-ID`; the query `since` is for a
    // deliberate replay. Honouring the header is what makes a reconnect gap-free.
    const lastEventId = req.headers['last-event-id'];
    const sinceRaw =
      optionalString(query.get('since')) ??
      (typeof lastEventId === 'string' && lastEventId !== '' ? lastEventId : undefined);
    const since = sinceRaw !== undefined && sinceRaw !== '' ? Number(sinceRaw) : undefined;

    if (since !== undefined && !Number.isFinite(since)) {
      throw new HttpError(400, 'INVALID_QUERY', "'since' must be a number");
    }

    // A reconnect always backfills from its last id; a fresh client may opt out
    // (`backfill=0`) because it is rebuilding the transcript from `messages()`.
    const wantBackfill = query.get('backfill') !== '0' || typeof lastEventId === 'string';

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Defeat any proxy that would buffer an event stream.
      'x-accel-buffering': 'no',
    });
    res.flushHeaders();

    // Deliberately NO `event:` name: EventSource only routes named events to
    // `addEventListener`, so naming them would force the client to enumerate the
    // 22 types and silently miss any new one. The type travels in `data`.
    const write = (item: StreamItem): void => {
      res.write(`id: ${item.seq}\ndata: ${JSON.stringify(clientState.decorateStreamItem(item))}\n\n`);
    };

    const filter = { ...(sessionId ? { sessionId } : {}), ...(since !== undefined ? { since } : {}) };

    let lastSeq = since ?? 0;
    if (wantBackfill) {
      // Written verbatim: `history()` already yields the shape `write` takes, so
      // there is nothing to translate and no second filter to keep in step.
      for (const past of await dirijen.events.history(filter)) {
        if (res.writableEnded) return;
        write(past);
        if (past.seq > lastSeq) lastSeq = past.seq;
      }
    }

    // A comment frame, so a client knows the stream is live even when idle.
    res.write(': connected\n\n');

    const iterator = dirijen.events.subscribe({ ...filter, since: lastSeq })[Symbol.asyncIterator]();
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);

    const shutdown = (): void => {
      clearInterval(heartbeat);
      // Resuming the generator with `return` runs its `finally`, which drops the
      // bus subscriber — no leak per closed tab.
      void iterator.return?.(undefined);
    };
    req.on('close', shutdown);

    try {
      for (;;) {
        const { value, done } = await iterator.next();
        if (done) break;
        if (res.writableEnded) break;
        write(value);
      }
    } finally {
      shutdown();
      if (!res.writableEnded) res.end();
    }
  };

  // --- server & core runtime logs (SSE) --------------------------------------

  const parseLogQuery = (query: URLSearchParams, lastEventId: string | string[] | undefined): LogQuery => {
    const afterRaw =
      optionalString(query.get('afterId')) ??
      (typeof lastEventId === 'string' && lastEventId !== '' ? lastEventId : undefined);
    const afterId = afterRaw !== undefined && afterRaw !== '' ? Number(afterRaw) : undefined;
    if (afterId !== undefined && !Number.isFinite(afterId)) {
      throw new HttpError(400, 'INVALID_QUERY', "'afterId' must be a number");
    }

    const levelRaw = optionalString(query.get('level'));
    let level: LogQuery['level'];
    if (levelRaw !== undefined) {
      if (levelRaw !== 'debug' && levelRaw !== 'info' && levelRaw !== 'warn' && levelRaw !== 'error') {
        throw new HttpError(400, 'INVALID_QUERY', `'level' must be one of debug, info, warn, error`);
      }
      level = levelRaw;
    }

    const sourceRaw = optionalString(query.get('source'));
    let source: LogQuery['source'];
    if (sourceRaw !== undefined) {
      if (sourceRaw !== 'core' && sourceRaw !== 'web') {
        throw new HttpError(400, 'INVALID_QUERY', `'source' must be one of core, web`);
      }
      source = sourceRaw;
    }

    const limitRaw = optionalString(query.get('limit'));
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      throw new HttpError(400, 'INVALID_QUERY', "'limit' must be a non-negative integer");
    }

    return { afterId, level, source, limit };
  };

  const streamLogs: Handler = async ({ req, res, query }) => {
    const { afterId, level, source, limit } = parseLogQuery(query, req.headers['last-event-id']);

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders();

    let deliveredId = afterId ?? 0;
    const write = (entry: import('../shared/api.ts').LogEntry): void => {
      if (entry.id <= deliveredId) return;
      if (level !== undefined && entry.level !== level) return;
      if (source !== undefined && entry.source !== source) return;
      deliveredId = entry.id;
      res.write(`id: ${entry.id}\ndata: ${JSON.stringify(entry)}\n\n`);
    };

    const unsubscribe = logBuffer.subscribe((entry) => {
      if (!res.writableEnded) write(entry);
    });

    for (const past of logBuffer.list({ afterId, level, source, limit })) {
      if (res.writableEnded) {
        unsubscribe();
        return;
      }
      write(past);
    }

    res.write(': connected\n\n');
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);

    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearInterval(heartbeat);
        unsubscribe();
        resolve();
      };
      req.once('close', done);
      res.once('close', done);
    });
    if (!res.writableEnded) res.end();
  };

  // --- routes ---------------------------------------------------------------

  const routes: Route[] = [
    route('GET', '/api/health', async ({ res }) => {
      sendJson(res, 200, {
        ok: true,
        version: deps.version,
        startedAt: deps.startedAt,
        uptimeMs: Date.now() - deps.startedAt,
      });
    }),

    route('GET', '/api/info', async ({ res }) => {
      const adapters = await dirijen.adapters.list();
      sendJson(res, 200, {
        name: '@dirijen/web',
        version: deps.version,
        contractVersion: (await import('@dirijen/core')).CONTRACT_VERSION,
        startedAt: deps.startedAt,
        // Prefills the "working directory" field — the server's own cwd is the
        // least surprising default for a local sample.
        cwd: process.cwd(),
        turnTimeoutMs: deps.turnTimeoutMs,
        adapters: adapters.map((adapter) => ({
          id: adapter.id,
          name: adapter.name,
          tier: adapter.tier,
          source: adapter.source,
          attention: adapter.attention,
          capabilities: adapter.capabilities,
          auth: adapter.auth,
        })),
      });
    }),

    // --- adapters -----------------------------------------------------------
    route('GET', '/api/adapters', async ({ res }) => {
      // `list()` is cheap and never spawns — probing is `get()`.
      sendJson(res, 200, (await dirijen.adapters.list()).map(decorateAdapterInfo));
    }),

    route('GET', '/api/adapters/:id', async ({ res, params }) => {
      sendJson(res, 200, decorateAdapterInfo(await dirijen.adapters.get(params.id as string)));
    }),

    route('GET', '/api/adapters/:id/models', async ({ res, params, query }) => {
      const refresh = optionalBool(query.get('refresh')) ?? false;
      sendJson(res, 200, await dirijen.adapters.models(params.id as string, { refresh }));
    }),

    // Gated by `session.importable`: a harness that cannot list its sessions is a typed refusal.
    route('GET', '/api/adapters/:id/native', async ({ res, params, query }) => {
      const cwd = optionalString(query.get('cwd'));
      sendJson(res, 200, await dirijen.adapters.listNative(params.id as string, cwd ? { cwd } : {}));
    }),

    // Gated by `capabilities.login`. The caller re-probes afterwards: an exit code is not a credential.
    route('POST', '/api/adapters/:id/login', async ({ req, res, params }) => {
      await req.resume();
      sendJson(res, 200, await dirijen.adapters.login(params.id as string));
    }),

    // --- workspaces ---------------------------------------------------------
    route('GET', '/api/workspaces', async ({ res }) => {
      sendJson(res, 200, clientState.listWorkspaces());
    }),

    route('GET', '/api/workspaces/:id', async ({ res, params }) => {
      sendJson(res, 200, clientState.getWorkspace(params.id as string));
    }),

    route('POST', '/api/workspaces', async ({ req, res }) => {
      const body = await readJson(req);
      const cwd = requireString(body.cwd, 'cwd');
      const name = optionalString(body.name);
      sendJson(res, 201, await clientState.ensureWorkspace(cwd, name));
    }),

    // --- sessions -----------------------------------------------------------
    route('GET', '/api/sessions', async ({ res, query }) => {
      const adapterId = optionalString(query.get('adapterId'));
      const state = optionalString(query.get('state'));
      const needingAttention = optionalBool(query.get('needingAttention'));
      // `archived=1` lists only archived, `archived=0` only live; omitted lists both.
      const archived = optionalBool(query.get('archived'));
      const coreSessions = await dirijen.sessions.list({
        ...(adapterId ? { adapterId } : {}),
        ...(state && state !== 'done' ? { state: state as Session['state'] } : {}),
        ...(needingAttention !== undefined ? { needingAttention } : {}),
      });
      sendJson(
        res,
        200,
        clientState.listSessions(coreSessions, {
          ...(archived !== undefined ? { archived } : {}),
          ...(state ? { state } : {}),
        }),
      );
    }),

    route('POST', '/api/sessions', async ({ req, res }) => {
      const body = await readJson(req);
      const adapterId = requireString(body.adapterId, 'adapterId');
      const cwd = requireString(body.cwd, 'cwd');

      // A missing cwd is a typo, not a harness failure — say so plainly rather
      // than surfacing ADAPTER_FAILED after a spawn.
      const info = await stat(cwd).catch(() => null);
      if (!info?.isDirectory()) {
        throw new HttpError(400, 'INVALID_BODY', `'cwd' is not a directory: ${cwd}`);
      }

      const model = optionalString(body.model);
      const permissionMode = optionalString(body.permissionMode);
      const title = optionalString(body.title);
      const onNoAnswer = optionalString(body.onNoAnswer);

      if (onNoAnswer !== undefined && !['deny', 'cancel', 'defer', 'allow_once'].includes(onNoAnswer)) {
        throw new HttpError(400, 'INVALID_BODY', "'onNoAnswer' must be deny|cancel|defer|allow_once");
      }

      const session = await dirijen.sessions.create({
        adapterId,
        cwd,
        ...(model ? { model } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(title ? { title } : {}),
        // A browser has a human attached, so the safe default is to deny rather
        // than to hang. Core still requires this for a non-asking adapter.
        onNoAnswer: (onNoAnswer as 'deny' | 'cancel' | 'defer' | 'allow_once' | undefined) ?? 'deny',
      });
      sendJson(res, 201, await clientState.onSessionCreated(session));
    }),

    /** `--continue`: the most recently used session matching the filter, without its id. */
    route('POST', '/api/sessions/resume-latest', async ({ req, res }) => {
      const body = await readJson(req);
      const adapterId = optionalString(body.adapterId);
      const archived = optionalBool(body.archived);
      const candidates = clientState.listSessions(
        await dirijen.sessions.list({ ...(adapterId ? { adapterId } : {}) }),
        { ...(archived !== undefined ? { archived } : {}) },
      );
      const newest = [...candidates].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!newest) {
        sendJson(res, 200, await dirijen.sessions.resumeLatest({ ...(adapterId ? { adapterId } : {}) }));
        return;
      }
      sendJson(res, 200, await clientState.onResumed(await dirijen.sessions.resume(newest.id)));
    }),

    route('GET', '/api/sessions/:id', async ({ res, params }) => {
      sendJson(res, 200, clientState.decorateSession(await dirijen.sessions.get(params.id as string)));
    }),

    // `DELETE` removes the session: its process ends and its record goes (the log stays).
    route('DELETE', '/api/sessions/:id', async ({ res, params }) => {
      const id = params.id as string;
      await dirijen.sessions.delete(id);
      await clientState.onDeleted(id);
      sendNoContent(res);
    }),

    route('POST', '/api/sessions/:id/close', async ({ req, res, params }) => {
      await req.resume();
      await dirijen.sessions.close(params.id as string);
      sendNoContent(res);
    }),

    route('POST', '/api/sessions/:id/model', async ({ req, res, params }) => {
      const body = await readJson(req);
      // `null` means "back to the harness default" — a real B value, not "unset".
      const model = body.model === null ? null : requireString(body.model, 'model');
      sendJson(
        res,
        200,
        clientState.decorateSession(await dirijen.sessions.setModel(params.id as string, model)),
      );
    }),

    /** The autonomy mode for FUTURE turns. Gated by `capabilities.modes`. */
    route('POST', '/api/sessions/:id/mode', async ({ req, res, params }) => {
      const body = await readJson(req);
      const permissionMode = nullableString(body.permissionMode, 'permissionMode');
      sendJson(
        res,
        200,
        clientState.decorateSession(await dirijen.sessions.setMode(params.id as string, permissionMode)),
      );
    }),

    /** Gated by `capabilities.config`; the value is checked against the option's choices. */
    route('POST', '/api/sessions/:id/config', async ({ req, res, params }) => {
      const body = await readJson(req);
      const optionId = requireString(body.optionId, 'optionId');
      if (typeof body.value !== 'string' && typeof body.value !== 'boolean') {
        throw new HttpError(400, 'INVALID_BODY', "'value' must be a string or a boolean");
      }
      sendJson(
        res,
        200,
        clientState.decorateSession(
          await dirijen.sessions.setConfig(params.id as string, optionId, body.value),
        ),
      );
    }),

    route('GET', '/api/sessions/:id/commands', async ({ res, params }) => {
      sendJson(res, 200, await dirijen.sessions.commands(params.id as string));
    }),

    /** Branch the conversation into a NEW session. Gated by `capabilities.fork`. */
    route('POST', '/api/sessions/:id/fork', async ({ req, res, params }) => {
      const body = await readJson(req);
      const title = optionalString(body.title);
      const model = optionalString(body.model);
      const permissionMode = optionalString(body.permissionMode);
      const onNoAnswer = parseNoAnswer(optionalString(body.onNoAnswer));
      const forked = await dirijen.sessions.fork(params.id as string, {
        ...(title ? { title } : {}),
        ...(model ? { model } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(onNoAnswer ? { onNoAnswer } : {}),
      });
      sendJson(res, 201, await clientState.onSessionCreated(forked));
    }),

    /** Summarise the context. Not a turn: its progress arrives as `compaction` events. */
    route('POST', '/api/sessions/:id/compact', async ({ req, res, params }) => {
      await req.resume();
      await dirijen.sessions.compact(params.id as string);
      sendNoContent(res, 202);
    }),

    /** Drop the conversation back to just BEFORE `turnId`. Gated by `capabilities.rollback`. */
    route('POST', '/api/sessions/:id/rollback', async ({ req, res, params }) => {
      const body = await readJson(req);
      await dirijen.sessions.rollback(params.id as string, requireString(body.turnId, 'turnId'));
      sendNoContent(res);
    }),

    route('POST', '/api/sessions/:id/rename', async ({ req, res, params }) => {
      const body = await readJson(req);
      const title = requireString(body.title, 'title');
      const session = await dirijen.sessions.get(params.id as string);
      sendJson(res, 200, await clientState.rename(session, title));
    }),

    /** Archive by default; `{ "archived": false }` restores. */
    route('POST', '/api/sessions/:id/archive', async ({ req, res, params }) => {
      const body = await readJson(req);
      const archived = body.archived === undefined ? true : optionalBool(body.archived);
      if (archived === undefined) {
        throw new HttpError(400, 'INVALID_BODY', "'archived' must be a boolean");
      }
      const session = await dirijen.sessions.get(params.id as string);
      sendJson(res, 200, await clientState.archive(session, archived));
    }),

    /** A user shell command, as a turn-less operation. Gated by `capabilities.shell`. */
    route('POST', '/api/sessions/:id/shell', async ({ req, res, params }) => {
      const body = await readJson(req);
      await dirijen.sessions.shell(params.id as string, requireString(body.command, 'command'));
      sendNoContent(res, 202);
    }),

    route('POST', '/api/sessions/:id/tasks/:taskId/stop', async ({ req, res, params }) => {
      await req.resume();
      await dirijen.sessions.stopTask(params.id as string, params.taskId as string);
      sendNoContent(res, 202);
    }),

    route('POST', '/api/sessions/:id/seen', async ({ req, res, params }) => {
      await req.resume();
      const session = await dirijen.sessions.get(params.id as string);
      sendJson(res, 200, await clientState.markSeen(session));
    }),

    route('POST', '/api/sessions/:id/interrupt', async ({ req, res, params }) => {
      await req.resume();
      await dirijen.sessions.interrupt(params.id as string);
      sendNoContent(res, 202);
    }),

    route('POST', '/api/sessions/:id/steer', async ({ req, res, params }) => {
      const body = await readJson(req);
      const text = requireString(body.text, 'text');
      await dirijen.sessions.steer(params.id as string, text);
      sendNoContent(res, 202);
    }),

    route('POST', '/api/sessions/:id/resume', async ({ req, res, params }) => {
      await req.resume();
      sendJson(res, 200, await clientState.onResumed(await dirijen.sessions.resume(params.id as string)));
    }),

    /**
     * Start a turn and answer once it is *running* — `await: false` is core's own
     * semantics, so the wire does not fake it with a macrotask race.
     *
     * Core still validates the call itself first, so a refusal (bad state, bad model,
     * compliance, policy) rejects THIS request. Only the turn's outcome moves to the
     * event stream, which is where a browser wants it.
     */
    route('POST', '/api/sessions/:id/prompt', async ({ req, res, params }) => {
      const body = await readJson(req);
      const id = params.id as string;
      const text = requireString(body.text, 'text');
      const interactive = optionalBool(body.interactive);
      const timeoutMs = body.timeoutMs === undefined ? deps.turnTimeoutMs : Number(body.timeoutMs);
      const effort = optionalString(body.effort);
      const onBusy = parseOnBusy(body.onBusy);

      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new HttpError(400, 'INVALID_BODY', "'timeoutMs' must be a positive number");
      }

      // Ensure the session exists before starting, so 404 wins over a later error.
      const before = await dirijen.sessions.get(id);

      const options: PromptOpts = {
        ...(interactive !== undefined ? { interactive } : {}),
        ...(effort ? { effort } : {}),
        ...(onBusy ? { onBusy } : {}),
        timeoutMs,
        await: false,
      };

      let turn: Turn;
      if (onBusy === 'queue' && BUSY_STATES.has(before.state)) {
        // A queued prompt settles when its turn RUNS, which can be minutes away, so this
        // request must not wait for it. A refusal (an empty prompt, say) settles at once,
        // so give the call one tick to show itself; if it has not, the prompt is queued.
        const call = dirijen.sessions.prompt(id, text, options);
        call.catch(() => undefined); // a queued turn that fails is reported on the event stream
        const early = await Promise.race([
          call.then(
            (turned) => ({ turn: turned }),
            (error: unknown) => ({ error }),
          ),
          new Promise<'queued'>((resolve) => setImmediate(() => resolve('queued'))),
        ]);
        if (early === 'queued') {
          await clientState.onPromptSubmitted(id);
          sendJson(res, 202, { sessionId: id, queued: true, accepted: true, state: before.state });
          return;
        }
        if ('error' in early) throw early.error;
        turn = early.turn;
      } else {
        turn = await dirijen.sessions.prompt(id, text, options);
        await clientState.onPromptSubmitted(id);
      }

      const session = clientState.decorateSession(await dirijen.sessions.get(id));
      sendJson(res, 202, {
        sessionId: id,
        turnId: turn.id,
        accepted: true,
        state: session.state,
      });
    }),

    route('GET', '/api/sessions/:id/messages', async ({ res, params, query }) => {
      const id = params.id as string;
      const limit = optionalString(query.get('limit'));
      const afterSeq = optionalString(query.get('afterSeq'));
      const roles = optionalString(query.get('roles'));
      const [messages, history] = await Promise.all([
        dirijen.sessions.messages(id, {
          ...(limit ? { limit: Number(limit) } : {}),
          ...(afterSeq ? { afterSeq: Number(afterSeq) } : {}),
          ...(roles ? { roles: roles.split(',') as never } : {}),
        }),
        dirijen.events.history({ sessionId: id }),
      ]);
      const headSeq = history.at(-1)?.seq ?? 0;
      res.setHeader('x-dirijen-seq', String(headSeq));
      sendJson(res, 200, messages);
    }),

    /**
     * Open a conversation the harness already has, in the folder it ran in. The
     * session carries the harness's id, so the next prompt continues it and
     * `GET .../history` pages its past transcript.
     */
    route('POST', '/api/sessions/resume-native', async ({ req, res }) => {
      const body = await readJson(req);
      const adapterId = requireString(body.adapterId, 'adapterId');
      const nativeId = requireString(body.nativeId, 'nativeId');
      const cwd = requireString(body.cwd, 'cwd');
      await requireDirectory(cwd);
      const title = optionalString(body.title);
      sendJson(
        res,
        201,
        await clientState.onSessionCreated(
          await dirijen.sessions.importNative(adapterId, nativeId, {
            cwd,
            ...(title ? { title } : {}),
            onNoAnswer: 'deny',
          }),
        ),
      );
    }),

    /** The harness's own past transcript, newest page first (`session.history`). */
    route('GET', '/api/sessions/:id/history', async ({ res, params, query }) => {
      const cursor = optionalString(query.get('cursor'));
      const limit = optionalString(query.get('limit'));
      sendJson(
        res,
        200,
        await dirijen.sessions.nativeHistory(params.id as string, {
          ...(cursor ? { cursor } : {}),
          ...(limit ? { limit: Number(limit) } : {}),
        }),
      );
    }),

    route('GET', '/api/sessions/:id/export', async ({ res, params, query }) => {
      const format = query.get('format') === 'markdown' ? 'markdown' : 'json';
      const messages = await dirijen.sessions.messages(params.id as string);
      const text = format === 'markdown' ? toMarkdown(messages) : JSON.stringify(messages, null, 2);
      sendText(
        res,
        200,
        text,
        format === 'markdown' ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
      );
    }),

    // --- attention ----------------------------------------------------------
    route('GET', '/api/attention', async ({ res, query }) => {
      const sessionId = optionalString(query.get('sessionId'));
      const kind = optionalString(query.get('kind'));
      const pending = optionalBool(query.get('pending'));
      sendJson(
        res,
        200,
        await dirijen.attention.list({
          ...(sessionId ? { sessionId } : {}),
          ...(kind ? { kind: kind as AttentionRequest['kind'] } : {}),
          ...(pending !== undefined ? { pending } : {}),
        }),
      );
    }),

    route('POST', '/api/attention/:requestId/answer', async ({ req, res, params }) => {
      const body = await readJson(req);
      const requestId = params.requestId as string;
      const outcome = toOutcome(body);

      // The UI always has the request from SSE, but looking it up keeps the wire
      // usable by a bare `curl` that only knows the id.
      const known = await dirijen.attention.list({ pending: false });
      const found = known.find((request) => request.id === requestId);

      const sessionId = optionalString(body.sessionId) ?? found?.sessionId;
      if (!sessionId) {
        throw new HttpError(404, 'ATTENTION_INVALID', `no attention request '${requestId}'`);
      }
      const generation = typeof body.generation === 'number' ? body.generation : (found?.generation ?? 0);

      // A *value*, never an exception — so the answer is data with a 200, and the
      // client branches on `acceptance` exactly as a core caller would.
      const acceptance = await dirijen.attention.answer(sessionId, requestId, generation, outcome);
      sendJson(res, 200, { acceptance, requestId, sessionId });
    }),

    // --- policy -------------------------------------------------------------
    route('POST', '/api/policy/explain', async ({ req, res }) => {
      const body = await readJson(req);
      const intent: PolicyIntent = {
        ...(optionalString(body.sessionId) ? { sessionId: optionalString(body.sessionId) } : {}),
        ...(optionalString(body.agent) ? { agent: optionalString(body.agent) } : {}),
        ...(optionalString(body.kind) ? { kind: optionalString(body.kind) as never } : {}),
        ...(isRecord(body) && typeof body.tool === 'string' ? { tool: body.tool } : {}),
        ...(isRecord(body) && typeof body.command === 'string' ? { command: body.command } : {}),
        ...(isRecord(body) && typeof body.path === 'string' ? { path: body.path } : {}),
      };
      sendJson(res, 200, await dirijen.policy.explain(intent));
    }),

    route('POST', '/api/policy', async ({ req, res }) => {
      const body = await readJson(req);
      const rules = Array.isArray(body) ? body : body.rules;
      if (!Array.isArray(rules)) {
        throw new HttpError(400, 'INVALID_BODY', 'expected a JSON array, or { rules: [...] }');
      }
      dirijen.policy.add(rules);
      sendNoContent(res, 204);
    }),

    route('POST', '/api/policy/load', async ({ req, res }) => {
      const body = await readJson(req);
      const file = requireString(body.file, 'file');
      dirijen.policy.add(await readPolicyRulesFile(file));
      sendNoContent(res, 204);
    }),

    // --- events & logs ------------------------------------------------------
    route('GET', '/api/events', streamEvents),
    route('GET', '/api/logs', async ({ res, query }) => {
      const parsed = parseLogQuery(query, undefined);
      sendJson(res, 200, {
        entries: logBuffer.list(parsed),
        lastId: logBuffer.lastId(),
      });
    }),
    route('GET', '/api/logs/stream', streamLogs),
  ];

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      const hit = match(routes, method === 'HEAD' ? 'GET' : method, url.pathname);

      if (hit) {
        // Node sets `_hasBody = false` for HEAD, so the handler may write freely.
        await hit.handler({ req, res, params: hit.params, query: url.searchParams });
        return;
      }

      // Not an API route: try the UI, then give up.
      if (url.pathname.startsWith('/api/')) {
        throw new HttpError(404, 'NOT_FOUND', `no route for ${method} ${url.pathname}`);
      }
      // The static layer refuses anything outside `public/`, so a traversal
      // attempt simply does not resolve there.
      if (await serveStatic(req, res, url.pathname)) return;

      // Unknown path → the app shell, so a refresh on a client-side route works.
      // Deliberately NOT for a path that tries to climb out of the root, and not
      // for something that looks like a missing asset: answering a traversal
      // attempt with a 200 shell would hide the attempt (found by the test).
      const decoded = decodePath(url.pathname);
      const climbsOut = decoded.split('/').includes('..') || decoded.includes('\0');
      const looksLikeFile = /\.[a-z0-9]+$/i.test(decoded);
      if ((req.method === 'GET' || req.method === 'HEAD') && !climbsOut && !looksLikeFile) {
        if (await serveStatic(req, res, '/')) return;
      }
      throw new HttpError(404, 'NOT_FOUND', `not found: ${url.pathname}`);
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status >= 500 || url.pathname.startsWith('/api/')) {
          logBuffer.push({
            source: 'web',
            level: error.status >= 500 ? 'error' : 'warn',
            message: `${method} ${url.pathname} -> ${error.status} ${error.code}: ${error.message}`,
          });
        }
      } else {
        logBuffer.push({
          source: 'web',
          level: 'error',
          message: `${method} ${url.pathname} -> ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      sendError(res, error);
    }
  };
}
