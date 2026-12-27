/**
 * Session configuration, state transitions, shell/task control, and metadata mutation routes.
 */

import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import { bindSubmittedPromptSeq, prepareInboundPromptContext } from './prompt-context.ts';
import {
  archiveSchema,
  mcpQuerySchema,
  parseOptionalBoolQuery,
  renameSchema,
  rollbackSchema,
  setConfigSchema,
  setEffortSchema,
  setModelSchema,
  setModeSchema,
  setWorkspaceSchema,
  shellSchema,
  steerSchema,
} from './session-schemas.ts';

export const sessionControlsRoutes: WireModule = {
  name: 'session-controls',
  register(app, services) {
    const { dirijen, clientState, hooks, coordination, pluginManager } = services;
    app.post('/api/sessions/:id/model', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, setModelSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'model' as const, model: body.model },
        { status: 400, code: 'INVALID_BODY', reason: 'model change rejected by plugin hook' },
      );
      const resolvedModel = hooked.model !== undefined ? hooked.model : body.model;
      const updated = await dirijen.sessions.setModel(id, resolvedModel);
      const { session } = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'model' as const,
        session: clientState.decorateSession(updated),
      });
      return c.json(session, 200);
    });

    app.post('/api/sessions/:id/mode', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, setModeSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'mode' as const, permissionMode: body.permissionMode },
        { status: 400, code: 'INVALID_BODY', reason: 'mode change rejected by plugin hook' },
      );
      const resolvedMode = hooked.permissionMode !== undefined ? hooked.permissionMode : body.permissionMode;
      const updated = await dirijen.sessions.setMode(id, resolvedMode);
      const { session } = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'mode' as const,
        session: clientState.decorateSession(updated),
      });
      return c.json(session, 200);
    });

    app.post('/api/sessions/:id/effort', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, setEffortSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'effort' as const, effort: body.effort },
        { status: 400, code: 'INVALID_BODY', reason: 'effort change rejected by plugin hook' },
      );
      const resolvedEffort = hooked.effort !== undefined ? hooked.effort : body.effort;
      const updated = await dirijen.sessions.setEffort(id, resolvedEffort);
      const { session } = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'effort' as const,
        session: clientState.decorateSession(updated),
      });
      return c.json(session, 200);
    });

    app.post('/api/sessions/:id/config', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, setConfigSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'config' as const, optionId: body.optionId, value: body.value },
        { status: 400, code: 'INVALID_BODY', reason: 'config change rejected by plugin hook' },
      );
      const resolvedOptionId = hooked.optionId ?? body.optionId;
      const resolvedValue = hooked.value ?? body.value;
      const updated = await dirijen.sessions.setConfig(id, resolvedOptionId, resolvedValue);
      const { session } = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'config' as const,
        session: clientState.decorateSession(updated),
      });
      return c.json(session, 200);
    });

    app.get('/api/sessions/:id/commands', async (c) =>
      c.json(await dirijen.sessions.commands(c.req.param('id'))),
    );

    app.get('/api/sessions/:id/mcp', async (c) => {
      const q = parseQuery(c, mcpQuerySchema);
      const refresh = parseOptionalBoolQuery(q.refresh, 'refresh');
      return c.json(
        await dirijen.sessions.mcpServers(c.req.param('id'), refresh === undefined ? undefined : { refresh }),
      );
    });

    app.post('/api/sessions/:id/compact', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'compact' as const },
        { status: 409, code: 'INVALID_STATE', reason: 'session compact blocked by plugin hook' },
      );
      // The route awaits the operation, so it can answer with what the harness
      // reported instead of "202 accepted" — a client that asked gets the
      // outcome, and a compaction that failed is still a completed request.
      const outcome = await dirijen.sessions.compact(id);
      const after = await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'compact' as const,
        outcome,
      });
      return c.json(after.outcome ?? outcome);
    });

    app.post('/api/sessions/:id/rollback', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, rollbackSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'rollback' as const, turnId: body.turnId },
        { status: 409, code: 'INVALID_STATE', reason: 'session rollback blocked by plugin hook' },
      );
      const resolvedTurnId = hooked.turnId ?? body.turnId;
      await dirijen.sessions.rollback(id, resolvedTurnId);
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'rollback' as const,
        turnId: resolvedTurnId,
      });
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/rename', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, renameSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'rename' as const, title: body.title },
        { status: 400, code: 'INVALID_BODY', reason: 'session rename rejected by plugin hook' },
      );
      const resolvedTitle = hooked.title ?? body.title;
      const session = await dirijen.sessions.get(id);
      const renamed = await clientState.rename(session, resolvedTitle);
      const after = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'rename' as const,
        session: renamed,
      });
      return c.json(after.session, 200);
    });

    app.post('/api/sessions/:id/archive', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, archiveSchema, { optional: true });
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'archive' as const, archived: body.archived ?? true },
        { status: 409, code: 'INVALID_STATE', reason: 'session archive blocked by plugin hook' },
      );
      const resolvedArchived = hooked.archived ?? body.archived ?? true;
      const session = await dirijen.sessions.get(id);
      const archived = await clientState.archive(session, resolvedArchived);
      const after = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'archive' as const,
        session: archived,
      });
      return c.json(after.session, 200);
    });

    app.post('/api/sessions/:id/workspace', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, setWorkspaceSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeUpdate',
        { sessionId: id, action: 'workspace' as const, workspaceId: body.workspaceId },
        { status: 400, code: 'INVALID_BODY', reason: 'session workspace move rejected by plugin hook' },
      );
      const resolvedWorkspaceId = hooked.workspaceId ?? body.workspaceId;
      const session = await dirijen.sessions.get(id);
      const moved = await clientState.setWorkspace(session, resolvedWorkspaceId);
      const after = await runAfterHook(hooks, 'session.afterUpdate', {
        sessionId: id,
        action: 'workspace' as const,
        session: moved,
      });
      return c.json(after.session, 200);
    });

    app.post('/api/sessions/:id/shell', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, shellSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'shell' as const, command: body.command },
        { status: 403, code: 'FORBIDDEN', reason: 'shell execution blocked by plugin hook' },
      );
      const resolvedCommand = hooked.command ?? body.command;
      await dirijen.sessions.shell(id, resolvedCommand);
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'shell' as const,
        command: resolvedCommand,
      });
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/tasks/:taskId/stop', async (c) => {
      const id = c.req.param('id');
      const taskId = c.req.param('taskId');
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'stopTask' as const, taskId },
        { status: 409, code: 'INVALID_STATE', reason: 'task stop blocked by plugin hook' },
      );
      const resolvedTaskId = hooked.taskId ?? taskId;
      await dirijen.sessions.stopTask(id, resolvedTaskId);
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'stopTask' as const,
        taskId: resolvedTaskId,
      });
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/seen', async (c) => {
      const id = c.req.param('id');
      const session = await dirijen.sessions.get(id);
      const updated = await clientState.markSeen(session);
      await runAfterHook(hooks, 'session.afterAction', { sessionId: id, action: 'seen' as const });
      return c.json(updated, 200);
    });

    app.post('/api/sessions/:id/interrupt', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'interrupt' as const },
        { status: 409, code: 'INVALID_STATE', reason: 'session interrupt blocked by plugin hook' },
      );
      await dirijen.sessions.interrupt(id);
      await runAfterHook(hooks, 'session.afterAction', { sessionId: id, action: 'interrupt' as const });
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/steer', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, steerSchema);
      const hooked = await runBeforeHook(
        hooks,
        'session.beforeAction',
        { sessionId: id, action: 'steer' as const, text: body.text },
        { status: 409, code: 'INVALID_STATE', reason: 'session steer blocked by plugin hook' },
      );
      const resolvedText = hooked.text ?? body.text;
      const currentSession = await dirijen.sessions.get(id);
      const prepared = await prepareInboundPromptContext({
        dirijen,
        clientState,
        ...(hooks !== undefined ? { hooks } : {}),
        session: currentSession,
        text: resolvedText,
        references: body.references,
        recallBody: body.recall,
        ...(coordination !== undefined ? { coordination } : {}),
        ...(pluginManager !== undefined ? { pluginDispatcher: pluginManager.agentToolDispatcher } : {}),
        pluginGrantPlacement: { kind: 'merge' as const },
        ...(services.fs !== undefined ? { fs: services.fs } : {}),
        mode: 'steer',
      });
      const clientRequestId = body.clientRequestId?.trim() ? body.clientRequestId.trim() : undefined;
      const { hasAttachmentPayload, afterSeq, pendingPrompt } = prepared;
      try {
        await dirijen.sessions.steer(id, prepared.text, {
          ...(clientRequestId !== undefined ? { clientRequestId } : {}),
          ...(prepared.contextRefs.length > 0 ? { context: [...prepared.contextRefs] } : {}),
          ...(prepared.referencedContext !== undefined
            ? { referencedContext: prepared.referencedContext }
            : {}),
          ...(prepared.recallOption !== undefined ? { recall: prepared.recallOption } : {}),
        });
      } catch (error) {
        prepared.pluginRollback?.rollback();
        pendingPrompt.cancel();
        throw error;
      }
      if (hasAttachmentPayload) {
        await bindSubmittedPromptSeq(dirijen, pendingPrompt, {
          sessionId: id,
          afterSeq,
          text: prepared.text,
          clientRequestId,
          eventTypes: ['steer.sent'],
        });
      }
      await runAfterHook(hooks, 'session.afterAction', {
        sessionId: id,
        action: 'steer' as const,
        text: resolvedText,
      });
      return c.body(null, 202);
    });
  },
};
