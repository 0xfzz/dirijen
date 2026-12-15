/**
 * Session lifecycle CRUD routes (`list`, `create`, `resume`, `fork`, `delete`, `close`).
 */

import { HttpError } from '../http.ts';
import { parseJsonBody, parseQuery, requireDirectory, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import {
  createSessionSchema,
  forkSchema,
  listSessionsQuerySchema,
  parseOptionalBoolQuery,
  resumeLatestSchema,
  resumeNativeSchema,
} from './session-schemas.ts';

async function hydrateSession(
  dirijen: Parameters<WireModule['register']>[1]['dirijen'],
  sessionId: string,
  warmup = true,
) {
  const prepared = await dirijen.sessions.prepare(sessionId, { warmup: false }).catch(() => null);
  if (warmup) {
    void dirijen.sessions.prepare(sessionId, { warmup: true }).catch(() => {});
  }
  return prepared;
}

export const sessionRoutes: WireModule = {
  name: 'sessions',
  register(app, { dirijen, clientState, hooks }) {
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
      await requireDirectory(body.cwd);
      const workspace = clientState.getWorkspace(body.workspaceId);
      let createBody = body;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.beforeCreate', { body: createBody, workspace })) as {
          body?: typeof createBody;
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(
            400,
            'INVALID_BODY',
            hooked.reason ?? 'session creation rejected by plugin hook',
          );
        }
        if (hooked?.body !== undefined) {
          createBody = hooked.body;
        }
      }

      let session = await dirijen.sessions.create({
        adapterId: createBody.adapterId,
        cwd: createBody.cwd,
        ...(createBody.model !== undefined ? { model: createBody.model } : {}),
        ...(createBody.permissionMode !== undefined ? { permissionMode: createBody.permissionMode } : {}),
        ...(createBody.effort !== undefined ? { effort: createBody.effort } : {}),
        ...(createBody.title !== undefined ? { title: createBody.title } : {}),
        ...(createBody.onNoAnswer !== undefined ? { onNoAnswer: createBody.onNoAnswer } : {}),
      });

      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.afterCreate', { session, workspace })) as {
          session?: typeof session;
        };
        if (hooked?.session !== undefined) {
          session = hooked.session;
        }
      }
      const decorated = await clientState.onSessionCreated(session, workspace.id);
      const hydrated = (await hydrateSession(dirijen, decorated.id)) ?? session;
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
      const hydrated = (await hydrateSession(dirijen, resumed.id)) ?? resumed;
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
      await requireDirectory(body.cwd);
      const workspace = clientState.getWorkspace(body.workspaceId);

      await runBeforeHook(
        hooks,
        'session.beforeCreate',
        { body, workspace, source: 'resume-native' },
        { status: 400, code: 'INVALID_BODY', reason: 'session import rejected by plugin hook' },
      );
      const imported = await dirijen.sessions.importNative(body.adapterId, body.nativeId, {
        cwd: body.cwd,
        ...(body.title !== undefined ? { title: body.title } : {}),
      });
      const { session: hookedImported } = await runAfterHook(hooks, 'session.afterCreate', {
        session: imported,
        workspace,
        source: 'resume-native',
      });
      const decorated = await clientState.onSessionCreated(hookedImported, workspace.id);
      const hydrated = (await hydrateSession(dirijen, decorated.id)) ?? hookedImported;
      return c.json(clientState.decorateSession(hydrated), 201);
    });

    app.get('/api/sessions/:id', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(clientState.decorateSession(session));
    });

    app.delete('/api/sessions/:id', async (c) => {
      const id = c.req.param('id');
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.beforeDelete', { sessionId: id })) as {
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(
            409,
            'INVALID_STATE',
            hooked.reason ?? 'session deletion blocked by plugin hook',
          );
        }
      }
      await dirijen.sessions.delete(id);
      await clientState.onDeleted(id);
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
      const hydrated = (await hydrateSession(dirijen, forkedDecorated.id)) ?? forked;
      return c.json(clientState.decorateSession(hydrated), 201);
    });

    app.post('/api/sessions/:id/prepare', async (c) => {
      const id = c.req.param('id');
      const warmupParam = c.req.query('warmup');
      const warmup = warmupParam === '1' || warmupParam === 'true';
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
      const hydrated = (await hydrateSession(dirijen, resumed.id)) ?? resumed;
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
