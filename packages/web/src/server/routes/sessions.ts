/**
 * Session lifecycle, messaging, prompt execution, model/mode switching, and
 * native import/export routes.
 */

import type { PromptOpts, Turn } from '@dirijen/core';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import {
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  requireDirectory,
  type WireModule,
} from '../router.ts';
import { toMarkdown } from '../transcript-markdown.ts';

const nonNulString = v.pipe(
  v.string(),
  v.check((val) => !val.includes('\0'), 'must not contain NUL bytes'),
);

const onNoAnswerSchema = v.picklist(['deny', 'cancel', 'defer', 'allow_once']);

const nonBlankString = v.pipe(
  nonNulString,
  v.transform((s) => s.trim()),
  v.minLength(1),
);

const createSessionSchema = v.object({
  adapterId: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
  cwd: nonBlankString,
  model: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  title: v.optional(v.string()),
  workspaceId: nonBlankString,
  onNoAnswer: v.optional(onNoAnswerSchema),
});

const resumeLatestSchema = v.object({
  adapterId: v.optional(v.string()),
  archived: v.optional(v.boolean()),
});

const resumeNativeSchema = v.object({
  adapterId: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
  nativeId: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
  cwd: nonBlankString,
  title: v.optional(v.string()),
  workspaceId: nonBlankString,
});

const setModelSchema = v.object({
  model: v.nullable(v.string()),
});

const setModeSchema = v.object({
  permissionMode: v.nullable(v.string()),
});

const setConfigSchema = v.object({
  optionId: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
  value: v.union([v.string(), v.boolean()]),
});

const forkSchema = v.object({
  title: v.optional(v.string()),
  model: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  onNoAnswer: v.optional(onNoAnswerSchema),
});

const rollbackSchema = v.object({
  turnId: v.pipe(v.string(), v.minLength(1)),
});

const renameSchema = v.object({
  title: v.pipe(
    nonNulString,
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
});

const archiveSchema = v.object({
  archived: v.optional(v.boolean()),
});

const setWorkspaceSchema = v.object({
  workspaceId: nonBlankString,
});

const updateDraftSchema = v.object({
  text: nonNulString,
  references: v.optional(v.array(v.record(v.string(), v.unknown()))),
});

const promptHistoryQuerySchema = v.object({
  sessionId: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  q: v.optional(v.string()),
  limit: v.optional(v.string()),
});

const shellSchema = v.object({
  command: v.pipe(v.string(), v.minLength(1)),
});

const steerSchema = v.object({
  text: v.pipe(
    nonNulString,
    v.check((s) => s.trim().length > 0, 'text cannot be empty'),
  ),
});

const attachmentInputSchema = v.object({
  id: v.optional(v.string()),
  uri: v.optional(v.string()),
  name: v.optional(v.string()),
  mediaType: v.optional(v.string()),
});

const promptSchema = v.object({
  text: v.optional(nonNulString),
  interactive: v.optional(v.boolean()),
  timeoutMs: v.optional(v.pipe(v.number(), v.finite(), v.gtValue(0))),
  effort: v.optional(v.string()),
  onBusy: v.optional(v.picklist(['reject', 'queue', 'steer'])),
  attachments: v.optional(v.array(attachmentInputSchema)),
});

const listSessionsQuerySchema = v.object({
  adapterId: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  state: v.optional(v.string()),
  needingAttention: v.optional(v.string()),
  archived: v.optional(v.string()),
});

const messagesQuerySchema = v.object({
  limit: v.optional(v.string()),
  afterSeq: v.optional(v.string()),
  beforeSeq: v.optional(v.string()),
  roles: v.optional(v.string()),
});

const nativeHistoryQuerySchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(v.string()),
});

const mcpQuerySchema = v.object({
  refresh: v.optional(v.string()),
});

function parseOptionalBoolQuery(raw: string | undefined, field: string): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new HttpError(400, 'INVALID_BODY', `'${field}' must be boolean (0/1/true/false)`);
}

export const sessionRoutes: WireModule = {
  name: 'sessions',
  register(app, { dirijen, clientState, defaultTurnTimeoutMs, hooks }) {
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
      return c.json(decorated, 201);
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
      const resumed = await dirijen.sessions.resume(newest.id);
      return c.json(await clientState.onResumed(resumed), 200);
    });

    app.post('/api/sessions/resume-native', async (c) => {
      const body = await parseJsonBody(c, resumeNativeSchema);
      await requireDirectory(body.cwd);
      const workspace = clientState.getWorkspace(body.workspaceId);

      const imported = await dirijen.sessions.importNative(body.adapterId, body.nativeId, {
        cwd: body.cwd,
        ...(body.title !== undefined ? { title: body.title } : {}),
      });
      const decorated = await clientState.onSessionCreated(imported, workspace.id);
      return c.json(decorated, 201);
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
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/close', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.close(id);
      await clientState.onDeleted(id);
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/model', async (c) => {
      const body = await parseJsonBody(c, setModelSchema);
      const updated = await dirijen.sessions.setModel(c.req.param('id'), body.model);
      return c.json(clientState.decorateSession(updated), 200);
    });

    app.post('/api/sessions/:id/mode', async (c) => {
      const body = await parseJsonBody(c, setModeSchema);
      const updated = await dirijen.sessions.setMode(c.req.param('id'), body.permissionMode);
      return c.json(clientState.decorateSession(updated), 200);
    });

    app.post('/api/sessions/:id/config', async (c) => {
      const body = await parseJsonBody(c, setConfigSchema);
      const updated = await dirijen.sessions.setConfig(c.req.param('id'), body.optionId, body.value);
      return c.json(clientState.decorateSession(updated), 200);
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

    app.post('/api/sessions/:id/fork', async (c) => {
      const parentId = c.req.param('id');
      const body = await parseJsonBody(c, forkSchema, { optional: true });
      const parentDecorated = clientState.decorateSession(await dirijen.sessions.get(parentId));
      const forked = await dirijen.sessions.fork(parentId, {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
        ...(body.onNoAnswer !== undefined ? { onNoAnswer: body.onNoAnswer } : {}),
      });
      return c.json(await clientState.onSessionCreated(forked, parentDecorated.workspaceId), 201);
    });

    app.post('/api/sessions/:id/compact', async (c) => {
      await dirijen.sessions.compact(c.req.param('id'));
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/rollback', async (c) => {
      const body = await parseJsonBody(c, rollbackSchema);
      await dirijen.sessions.rollback(c.req.param('id'), body.turnId);
      return c.body(null, 204);
    });

    app.post('/api/sessions/:id/rename', async (c) => {
      const body = await parseJsonBody(c, renameSchema);
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await clientState.rename(session, body.title), 200);
    });

    app.post('/api/sessions/:id/archive', async (c) => {
      const body = await parseJsonBody(c, archiveSchema, { optional: true });
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await clientState.archive(session, body.archived ?? true), 200);
    });

    app.post('/api/sessions/:id/workspace', async (c) => {
      const body = await parseJsonBody(c, setWorkspaceSchema);
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await clientState.setWorkspace(session, body.workspaceId), 200);
    });

    app.post('/api/sessions/:id/shell', async (c) => {
      const body = await parseJsonBody(c, shellSchema);
      await dirijen.sessions.shell(c.req.param('id'), body.command);
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/tasks/:taskId/stop', async (c) => {
      await dirijen.sessions.stopTask(c.req.param('id'), c.req.param('taskId'));
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/seen', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await clientState.markSeen(session), 200);
    });

    app.post('/api/sessions/:id/interrupt', async (c) => {
      await dirijen.sessions.interrupt(c.req.param('id'));
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/steer', async (c) => {
      const body = await parseJsonBody(c, steerSchema);
      await dirijen.sessions.steer(c.req.param('id'), body.text);
      return c.body(null, 202);
    });

    app.post('/api/sessions/:id/resume', async (c) => {
      const resumed = await dirijen.sessions.resume(c.req.param('id'));
      return c.json(await clientState.onResumed(resumed), 200);
    });

    app.post('/api/sessions/:id/prompt', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, promptSchema);
      const rawText = body.text ?? '';
      const attachmentInputs = body.attachments ?? [];
      if (rawText.trim() === '' && attachmentInputs.length === 0) {
        throw new HttpError(400, 'INVALID_BODY', "prompt requires non-blank 'text' or 'attachments'");
      }

      const before = await dirijen.sessions.get(id);
      const { coreAttachments, displayAttachments } =
        attachmentInputs.length > 0
          ? await clientState.attachments.resolvePromptInputs(attachmentInputs)
          : { coreAttachments: [], displayAttachments: [] };
      const syntheticText = rawText.trim() === '' && coreAttachments.length > 0;
      let promptText = syntheticText ? 'See attached.' : rawText;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.beforePrompt', { sessionId: id, text: promptText })) as {
          text?: string;
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(409, 'INVALID_STATE', hooked.reason ?? 'prompt rejected by plugin hook');
        }
        if (typeof hooked?.text === 'string') promptText = hooked.text;
      }

      const options: PromptOpts = {
        ...(body.interactive !== undefined ? { interactive: body.interactive } : {}),
        ...(body.effort !== undefined ? { effort: body.effort } : {}),
        ...(body.onBusy !== undefined ? { onBusy: body.onBusy } : {}),
        timeoutMs: body.timeoutMs ?? defaultTurnTimeoutMs,
        ...(coreAttachments.length > 0 ? { attachments: coreAttachments } : {}),
        await: false,
      };

      const hasAttachmentPayload = displayAttachments.length > 0 || syntheticText;
      const afterSeq = hasAttachmentPayload
        ? ((await dirijen.events.history({ sessionId: id })).at(-1)?.seq ?? 0)
        : 0;
      const pendingPrompt = clientState.preparePromptAttachments(
        id,
        afterSeq,
        promptText,
        displayAttachments,
        syntheticText,
      );

      let turn: Turn;
      try {
        if (body.onBusy === 'queue' && before.state === 'working') {
          const call = dirijen.sessions.prompt(id, promptText, options);
          call.catch(() => pendingPrompt.cancel());
          const early = await Promise.race([
            call.then(
              (turned) => ({ turn: turned }),
              (error: unknown) => ({ error }),
            ),
            new Promise<'queued'>((resolveRace) => setImmediate(() => resolveRace('queued'))),
          ]);
          if (early === 'queued') {
            await clientState.onPromptSubmitted(id, rawText);
            return c.json({ sessionId: id, queued: true, accepted: true, state: before.state }, 202);
          }
          if ('error' in early) throw early.error;
          turn = early.turn;
        } else {
          turn = await dirijen.sessions.prompt(id, promptText, options);
        }
      } catch (error) {
        pendingPrompt.cancel();
        throw error;
      }

      if (hasAttachmentPayload) {
        const recent = await dirijen.events.history({ sessionId: id, since: afterSeq });
        const matched = recent.find(
          (item) =>
            item.stream === 'runtime' &&
            item.event.type === 'prompt.submitted' &&
            item.event.text === promptText,
        );
        if (matched) {
          await pendingPrompt.bindSeq(matched.seq);
        }
      }

      await clientState.onPromptSubmitted(id, rawText);
      let finalTurn = turn;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.afterPrompt', { sessionId: id, turn: finalTurn })) as {
          turn?: typeof finalTurn;
        };
        if (hooked?.turn !== undefined) finalTurn = hooked.turn;
      }
      const session = clientState.decorateSession(await dirijen.sessions.get(id));
      return c.json(
        {
          sessionId: id,
          turnId: finalTurn.id,
          accepted: true,
          state: session.state,
        },
        202,
      );
    });

    app.get('/api/sessions/:id/messages', async (c) => {
      const id = c.req.param('id');
      const q = parseQuery(c, messagesQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const afterSeq = parseOptionalIntQuery(q.afterSeq, 'afterSeq');
      const beforeSeq = parseOptionalIntQuery(q.beforeSeq, 'beforeSeq');
      const roles = q.roles
        ?.split(',')
        .map((role) => role.trim())
        .filter((role) => role !== '') as Array<'user' | 'assistant' | 'system'> | undefined;

      const [messages, history] = await Promise.all([
        dirijen.sessions.messages(id, {
          ...(limit !== undefined ? { limit } : {}),
          ...(afterSeq !== undefined ? { afterSeq } : {}),
          ...(beforeSeq !== undefined ? { beforeSeq } : {}),
          ...(roles && roles.length > 0 ? { roles } : {}),
        }),
        dirijen.events.history({ sessionId: id }),
      ]);
      const headSeq = history.at(-1)?.seq ?? 0;
      c.header('x-dirijen-seq', String(headSeq));
      let finalMessages = messages;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('messages.beforeRespond', {
          sessionId: id,
          messages: finalMessages,
        })) as { messages?: typeof finalMessages };
        if (Array.isArray(hooked?.messages)) {
          finalMessages = hooked.messages;
        }
      }
      return c.json(clientState.decorateMessages(id, finalMessages), 200);
    });

    app.get('/api/sessions/:id/history', async (c) => {
      const q = parseQuery(c, nativeHistoryQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const history = await dirijen.sessions.nativeHistory(c.req.param('id'), {
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      return c.json(history, 200);
    });

    app.get('/api/sessions/:id/export', async (c) => {
      const format = c.req.query('format') === 'markdown' ? 'markdown' : 'json';
      const messages = await dirijen.sessions.messages(c.req.param('id'));
      const text = format === 'markdown' ? toMarkdown(messages) : JSON.stringify(messages, null, 2);
      const contentType =
        format === 'markdown' ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8';
      return c.text(text, 200, { 'content-type': contentType });
    });

    app.get('/api/sessions/:id/draft', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.get(id);
      const draft = clientState.getDraft(id);
      return c.json(draft ?? { sessionId: id, text: '', references: [], updatedAt: 0 }, 200);
    });

    app.put('/api/sessions/:id/draft', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.get(id);
      const body = await parseJsonBody(c, updateDraftSchema);
      const refs = (body.references ?? []) as unknown as Parameters<typeof clientState.saveDraft>[2];
      const saved = clientState.saveDraft(id, body.text, refs);
      return c.json(saved ?? { sessionId: id, text: '', references: [], updatedAt: 0 }, 200);
    });

    app.delete('/api/sessions/:id/draft', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.get(id);
      clientState.clearDraft(id);
      return c.body(null, 204);
    });

    app.get('/api/prompts/history', async (c) => {
      const q = parseQuery(c, promptHistoryQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const items = clientState.listPromptHistory({
        ...(q.sessionId ? { sessionId: q.sessionId } : {}),
        ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
        ...(q.q !== undefined ? { q: q.q } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      return c.json(items, 200);
    });
  },
};
