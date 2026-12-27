/**
 * Session lifecycle CRUD routes (`list`, `create`, `resume`, `fork`, `delete`, `close`).
 */

import * as v from 'valibot';
import { MetadataCache } from '../caches.ts';
import { HttpError } from '../http.ts';
import { parseBoolQuery, parseBoolQueryDefault } from '../query.ts';
import {
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  requireDirectory,
  type WireModule,
} from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import { createNativeSearchCache, searchNativeSessions } from './native-session-search.ts';
import { resolveDefaultPermissionMode } from './prompt-context.ts';
import {
  createSessionSchema,
  forkSchema,
  listSessionsQuerySchema,
  parseOptionalBoolQuery,
  resumeLatestSchema,
  resumeNativeSchema,
  sessionRecallQuerySchema,
  sessionSearchQuerySchema,
} from './session-schemas.ts';

export const sessionRoutes: WireModule = {
  name: 'sessions',
  register(app, services) {
    const { dirijen, clientState, hooks } = services;
    // Offline adapter metadata (commands/MCP) learned per adapter+cwd for 30s
    // with in-flight coalescing, so rapid session creates do not re-scan the
    // adapter config on the awaited path. No adapter register/unregister seam
    // is reachable from this module, so invalidation is TTL-only here
    // (`MetadataCache.invalidateAdapter` is ready for such a seam); caching
    // inside core `prepare` remains the better long-term home.
    const metadataCache = services.metadataCache ?? new MetadataCache();
    const nativeSearchCache = services.nativeSearchCache ?? createNativeSearchCache();

    const hydrateSession = async (sessionId: string, warmup = true) => {
      const fireWarmup = (): void => {
        if (warmup) {
          void dirijen.sessions.prepare(sessionId, { warmup: true }).catch(() => {});
        }
      };
      const base = await dirijen.sessions.get(sessionId).catch(() => null);
      if (base === null) {
        const prepared = await dirijen.sessions.prepare(sessionId, { warmup: false }).catch(() => null);
        fireWarmup();
        return prepared;
      }
      // Already hydrated by core: `prepare` is then a cheap seed/no-op.
      if (base.commands.length > 0 || base.mcpStatus !== undefined) {
        const prepared = await dirijen.sessions.prepare(sessionId, { warmup: false }).catch(() => null);
        fireWarmup();
        return prepared;
      }
      // Unhydrated (fresh, forked, imported): share metadata learned for this
      // adapter+cwd. The loader runs core `prepare` once on the leader
      // session; concurrent followers merge the same metadata onto their own
      // snapshot instead of scanning again on the awaited path.
      const key = MetadataCache.keyFor(base.adapterId, base.cwd);
      try {
        const metadata = await metadataCache.getOrLoad(key, async () => {
          const prepared = await dirijen.sessions.prepare(sessionId, { warmup: false });
          return { commands: prepared.commands, mcpServers: prepared.mcpStatus ?? [] };
        });
        fireWarmup();
        // The leader's live session object was reduced by its own `prepare`.
        if (base.commands.length > 0 || base.mcpStatus !== undefined) return base;
        return {
          ...base,
          commands: [...metadata.commands],
          mcpStatus: [...metadata.mcpServers],
        };
      } catch {
        fireWarmup();
        return null;
      }
    };

    app.get('/api/sessions', async (c) => {
      const q = parseQuery(c, listSessionsQuerySchema);
      const needingAttention = parseOptionalBoolQuery(q.needingAttention, 'needingAttention');
      const archived = parseOptionalBoolQuery(q.archived, 'archived');

      const coreSessions = await dirijen.sessions.list({
        ...(q.adapterId ? { adapterId: q.adapterId } : {}),
        ...(needingAttention !== undefined ? { needingAttention } : {}),
      });

      const list = clientState.listSessions(coreSessions, {
        ...(archived !== undefined ? { archived } : {}),
        ...(q.state ? { state: q.state } : {}),
        ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
      });
      return c.json(list);
    });

    app.post('/api/sessions', async (c) => {
      const body = await parseJsonBody(c, createSessionSchema);
      await requireDirectory(body.cwd, services.fs);
      const workspace = clientState.getWorkspace(body.workspaceId);
      const beforeCreate = await runBeforeHook(
        hooks,
        'session.beforeCreate',
        { body, workspace },
        { status: 400, code: 'INVALID_BODY', reason: 'session creation rejected by plugin hook' },
      );
      const parsedCreate = v.safeParse(createSessionSchema, beforeCreate.body);
      if (!parsedCreate.success) {
        throw new HttpError(400, 'INVALID_BODY', 'plugin hook produced an invalid session body');
      }
      const createBody = parsedCreate.output;

      const permissionMode =
        createBody.permissionMode ?? (await resolveDefaultPermissionMode(dirijen, createBody.adapterId));
      let session = await dirijen.sessions.create({
        adapterId: createBody.adapterId,
        cwd: createBody.cwd,
        ...(createBody.model !== undefined ? { model: createBody.model } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(createBody.effort !== undefined ? { effort: createBody.effort } : {}),
        ...(createBody.title !== undefined ? { title: createBody.title } : {}),
        ...(createBody.onNoAnswer !== undefined ? { onNoAnswer: createBody.onNoAnswer } : {}),
      });

      const afterCreate = await runAfterHook(hooks, 'session.afterCreate', { session, workspace });
      session = afterCreate.session;
      const decorated = await clientState.onSessionCreated(session, workspace.id);
      const hydrated = (await hydrateSession(decorated.id)) ?? session;
      return c.json(clientState.decorateSession(hydrated), 201);
    });

    app.post('/api/sessions/resume-latest', async (c) => {
      const body = await parseJsonBody(c, resumeLatestSchema, { optional: true });
      const existing = clientState.listSessions(
        await dirijen.sessions.list({ ...(body.adapterId ? { adapterId: body.adapterId } : {}) }),
        { ...(body.archived !== undefined ? { archived: body.archived } : {}) },
      );
      const [newest] = existing;
      if (!newest) {
        return c.json(
          await dirijen.sessions.resumeLatest({ ...(body.adapterId ? { adapterId: body.adapterId } : {}) }),
          200,
        );
      }
      await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: newest.id, action: 'resume' as const },
        { status: 409, code: 'INVALID_STATE', reason: 'session resume blocked by plugin hook' },
      );
      const resumed = await dirijen.sessions.resume(newest.id);
      const hydrated = (await hydrateSession(resumed.id)) ?? resumed;
      const decorated = await clientState.onResumed(hydrated);
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: newest.id,
        action: 'resume' as const,
        session: decorated,
      });
      return c.json(decorated, 200);
    });

    app.post('/api/sessions/resume-native', async (c) => {
      const body = await parseJsonBody(c, resumeNativeSchema);
      await requireDirectory(body.cwd, services.fs);
      const workspace = clientState.getWorkspace(body.workspaceId);

      await runBeforeHook(
        hooks,
        'session.beforeCreate',
        { body, workspace, source: 'resume-native' },
        { status: 400, code: 'INVALID_BODY', reason: 'session import rejected by plugin hook' },
      );
      const permissionMode =
        body.permissionMode ?? (await resolveDefaultPermissionMode(dirijen, body.adapterId));
      const imported = await dirijen.sessions.importNative(body.adapterId, body.nativeId, {
        cwd: body.cwd,
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(body.effort !== undefined ? { effort: body.effort } : {}),
      });
      const { session: hookedImported } = await runAfterHook(hooks, 'session.afterCreate', {
        session: imported,
        workspace,
        source: 'resume-native',
      });
      const decorated = await clientState.onSessionCreated(hookedImported, workspace.id);
      const hydrated = (await hydrateSession(decorated.id)) ?? hookedImported;
      return c.json(clientState.decorateSession(hydrated), 201);
    });

    // Registered before `GET /api/sessions/:id` so `search` is not read as an id.
    app.get('/api/sessions/search', async (c) => {
      const q = parseQuery(c, sessionSearchQuerySchema);
      const queryText = q.q?.trim() ?? '';
      if (queryText === '') {
        throw new HttpError(400, 'INVALID_QUERY', "query parameter 'q' is required");
      }
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const adapterId = q.adapterId?.trim() || undefined;
      let cwd = q.cwd?.trim() || undefined;
      const workspaceId = q.workspaceId?.trim() || undefined;

      let workspaceSessionIds: ReadonlySet<string> | undefined;
      if (workspaceId !== undefined) {
        clientState.getWorkspace(workspaceId);
        workspaceSessionIds = new Set(clientState.sessionIdsInWorkspace(workspaceId));
        if (cwd === undefined && workspaceSessionIds.size > 0) {
          // Workspaces are folderless and may span cwds; push a cwd filter
          // down only when every member session shares one directory. The
          // exact workspace filter below applies either way.
          const cwds = new Set<string>();
          for (const memberId of workspaceSessionIds) {
            const member = await dirijen.sessions.get(memberId).catch(() => null);
            if (member !== null) cwds.add(member.cwd);
          }
          if (cwds.size === 1) cwd = [...cwds][0];
        }
      }

      const query = {
        q: queryText,
        ...(adapterId !== undefined ? { adapterId } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(q.mode !== undefined ? { mode: q.mode } : {}),
        ...(q.pattern !== undefined && q.pattern !== '' ? { pattern: q.pattern } : {}),
        ...(q.scope !== undefined ? { scope: q.scope } : {}),
      };
      const before = await runBeforeHook(
        hooks,
        'sessions.beforeSearch',
        { query: { ...query, ...(workspaceId !== undefined ? { workspaceId } : {}) } },
        { status: 400, code: 'INVALID_QUERY', reason: 'session search blocked by plugin hook' },
      );
      const hookedQuery = before.query;
      const effectiveQuery = {
        q: typeof hookedQuery.q === 'string' && hookedQuery.q.trim() !== '' ? hookedQuery.q : query.q,
        ...(typeof hookedQuery.adapterId === 'string' && hookedQuery.adapterId.trim() !== ''
          ? { adapterId: hookedQuery.adapterId }
          : adapterId !== undefined
            ? { adapterId }
            : {}),
        ...(typeof hookedQuery.cwd === 'string' && hookedQuery.cwd !== ''
          ? { cwd: hookedQuery.cwd }
          : cwd !== undefined
            ? { cwd }
            : {}),
        ...(typeof hookedQuery.limit === 'number' && Number.isFinite(hookedQuery.limit)
          ? { limit: hookedQuery.limit }
          : limit !== undefined
            ? { limit }
            : {}),
        ...(hookedQuery.mode === 'regex' || hookedQuery.mode === 'keyword'
          ? { mode: hookedQuery.mode }
          : q.mode !== undefined
            ? { mode: q.mode }
            : {}),
        ...(typeof hookedQuery.pattern === 'string' && hookedQuery.pattern !== ''
          ? { pattern: hookedQuery.pattern }
          : q.pattern !== undefined && q.pattern !== ''
            ? { pattern: q.pattern }
            : {}),
        ...(hookedQuery.scope === 'cwd' ||
        hookedQuery.scope === 'workspace' ||
        hookedQuery.scope === 'repo' ||
        hookedQuery.scope === 'all'
          ? { scope: hookedQuery.scope }
          : q.scope !== undefined
            ? { scope: q.scope }
            : {}),
      };
      let hits = await dirijen.sessions.search(effectiveQuery);
      if (workspaceSessionIds !== undefined) {
        hits = hits.filter((hit: { readonly sessionId: string }) => workspaceSessionIds.has(hit.sessionId));
      } else if (parseBoolQueryDefault(q.includeNative, 'includeNative', true)) {
        const nativeHits = await searchNativeSessions({
          dirijen,
          cache: nativeSearchCache,
          q: effectiveQuery.q,
          ...(effectiveQuery.adapterId !== undefined ? { adapterId: effectiveQuery.adapterId } : {}),
          ...(effectiveQuery.cwd !== undefined ? { cwd: effectiveQuery.cwd } : {}),
          ...(effectiveQuery.mode !== undefined ? { mode: effectiveQuery.mode } : {}),
          ...(effectiveQuery.pattern !== undefined ? { pattern: effectiveQuery.pattern } : {}),
          ...(effectiveQuery.limit !== undefined ? { limit: effectiveQuery.limit } : {}),
        });
        if (nativeHits.length > 0) {
          const cap = Math.min(50, Math.max(1, Math.floor(effectiveQuery.limit ?? 10)));
          hits = [...hits, ...nativeHits]
            .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
            .slice(0, cap);
        }
      }
      const after = await runAfterHook(hooks, 'sessions.afterSearch', {
        query: effectiveQuery,
        hits,
      });
      return c.json(after.hits, 200);
    });

    app.get('/api/sessions/:id/recall', async (c) => {
      const id = c.req.param('id');
      const q = parseQuery(c, sessionRecallQuerySchema);
      const aroundSeq = parseOptionalIntQuery(q.aroundSeq, 'aroundSeq');
      const maxChars = parseOptionalIntQuery(q.maxChars, 'maxChars');
      const lastTurns = parseOptionalIntQuery(q.lastTurns, 'lastTurns');
      const maxTokens = parseOptionalIntQuery(q.maxTokens, 'maxTokens');
      let lines: { start: number; end: number } | undefined;
      if (q.lines !== undefined && q.lines.trim() !== '') {
        const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(q.lines);
        if (!match) throw new HttpError(400, 'INVALID_QUERY', "'lines' must look like 10-20");
        const start = Number(match[1]);
        const end = match[2] !== undefined ? Number(match[2]) : start;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
          throw new HttpError(400, 'INVALID_QUERY', "'lines' must be a positive line range");
        }
        lines = { start, end };
      }
      const opts = {
        ...(q.q !== undefined && q.q.trim() !== '' ? { query: q.q } : {}),
        ...(aroundSeq !== undefined ? { aroundSeq } : {}),
        ...(maxChars !== undefined ? { maxChars } : {}),
        ...(lastTurns !== undefined ? { lastTurns } : {}),
        ...(q.view !== undefined ? { view: q.view } : {}),
        ...(q.grep !== undefined && q.grep !== '' ? { grep: q.grep } : {}),
        ...(q.lines !== undefined && lines !== undefined ? { lines } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      };
      const before = await runBeforeHook(
        hooks,
        'sessions.beforeRecall',
        { sessionId: id, opts },
        { status: 409, code: 'INVALID_STATE', reason: 'session recall blocked by plugin hook' },
      );
      const digest = await dirijen.sessions.recall(id, before.opts);
      const after = await runAfterHook(hooks, 'sessions.afterRecall', { sessionId: id, digest });
      return c.json(after.digest, 200);
    });

    app.get('/api/sessions/:id', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(clientState.decorateSession(session));
    });

    app.delete('/api/sessions/:id', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'session.beforeDelete',
        { sessionId: id },
        { status: 409, code: 'INVALID_STATE', reason: 'session deletion blocked by plugin hook' },
      );
      await dirijen.sessions.delete(id);
      await clientState.onDeleted(id);
      services.onSessionTeardown?.(id);
      await runAfterHook(hooks, 'session.afterDelete', { sessionId: id });
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/close', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'session.beforeDelete',
        { sessionId: id, reason: 'close' },
        { status: 409, code: 'INVALID_STATE', reason: 'session close blocked by plugin hook' },
      );
      await dirijen.sessions.close(id);
      await clientState.onDeleted(id);
      services.onSessionTeardown?.(id);
      await runAfterHook(hooks, 'session.afterDelete', { sessionId: id, reason: 'close' });
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/fork', async (c) => {
      const parentId = c.req.param('id');
      const body = await parseJsonBody(c, forkSchema, { optional: true });
      const parentDecorated = clientState.decorateSession(await dirijen.sessions.get(parentId));
      const workspace = clientState.getWorkspace(parentDecorated.workspaceId);
      await runBeforeHook(
        hooks,
        'session.beforeCreate',
        { body, workspace, source: 'fork', parentId },
        { status: 400, code: 'INVALID_BODY', reason: 'session fork rejected by plugin hook' },
      );
      const created = await dirijen.sessions.fork(parentId, {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
        ...(body.effort !== undefined ? { effort: body.effort } : {}),
        ...(body.onNoAnswer !== undefined ? { onNoAnswer: body.onNoAnswer } : {}),
      });
      const { session: forked } = await runAfterHook(hooks, 'session.afterCreate', {
        session: created,
        workspace,
        source: 'fork',
        parentId,
      });
      const forkedDecorated = await clientState.onSessionCreated(forked, parentDecorated.workspaceId);
      const hydrated = (await hydrateSession(forkedDecorated.id)) ?? forked;
      return c.json(clientState.decorateSession(hydrated), 201);
    });

    app.post('/api/sessions/:id/prepare', async (c) => {
      const id = c.req.param('id');
      const warmup = parseBoolQuery(c.req.query('warmup'), 'warmup');
      const prepared = await dirijen.sessions.prepare(id, { warmup });
      return c.json(clientState.decorateSession(prepared), 200);
    });

    app.post('/api/sessions/:id/resume', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'resume' as const },
        { status: 409, code: 'INVALID_STATE', reason: 'session resume blocked by plugin hook' },
      );
      const resumed = await dirijen.sessions.resume(id);
      const hydrated = (await hydrateSession(resumed.id)) ?? resumed;
      const decorated = await clientState.onResumed(hydrated);
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'resume' as const,
        session: decorated,
      });
      return c.json(decorated, 200);
    });
  },
};
