/**
 * Session prompt execution, message/history/export projection, drafts, and prompt history routes.
 */

import type { Dirijen, PromptOpts, Turn } from '@dirijen/protocol';
import type { PromptReference, SessionAuthSnapshot } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';
import { toMarkdown } from '../transcript-markdown.ts';
import { runAfterHook } from './hook-seams.ts';
import {
  messagesQuerySchema,
  nativeHistoryQuerySchema,
  promptHistoryQuerySchema,
  promptSchema,
  updateDraftSchema,
} from './session-schemas.ts';

const PROMPT_REFERENCE_KINDS: ReadonlySet<string> = new Set(['file', 'selection', 'git-diff', 'session']);

/** Runtime guard for draft references arriving as untyped JSON records. */
function isPromptReference(
  value: Record<string, unknown>,
): value is PromptReference & Record<string, unknown> {
  if (
    typeof value['id'] !== 'string' ||
    typeof value['kind'] !== 'string' ||
    !PROMPT_REFERENCE_KINDS.has(value['kind']) ||
    typeof value['name'] !== 'string' ||
    typeof value['detail'] !== 'string' ||
    typeof value['token'] !== 'string' ||
    typeof value['path'] !== 'string' ||
    typeof value['serialized'] !== 'string'
  ) {
    return false;
  }
  const range = value['range'];
  if (
    range !== undefined &&
    (typeof range !== 'object' ||
      range === null ||
      typeof Reflect.get(range, 'start') !== 'number' ||
      typeof Reflect.get(range, 'end') !== 'number')
  ) {
    return false;
  }
  return true;
}

async function resolveSessionAuthSnapshot(
  dirijen: Dirijen,
  adapterId: string,
): Promise<SessionAuthSnapshot | undefined> {
  const info = await dirijen.adapters.get(adapterId).catch(() => null);
  const auth = info?.probe?.installed ? info.probe.auth : undefined;
  if (auth?.state !== 'authenticated') return undefined;
  return {
    mode: auth.mode,
    ...(auth.account ? { account: auth.account } : {}),
    ...(auth.provider ? { provider: auth.provider } : {}),
  };
}

export const sessionMessageRoutes: WireModule = {
  name: 'session-messages',
  register(app, { dirijen, clientState, defaultTurnTimeoutMs, hooks }) {
    app.post('/api/sessions/:id/prompt', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, promptSchema);
      const rawText = body.text ?? '';
      // Valibot output carries explicit `| undefined`; rebuild exact-optional inputs.
      const attachmentInputs = (body.attachments ?? []).map((a) => ({
        ...(a.id !== undefined ? { id: a.id } : {}),
        ...(a.uri !== undefined ? { uri: a.uri } : {}),
        ...(a.name !== undefined ? { name: a.name } : {}),
        ...(a.mediaType !== undefined ? { mediaType: a.mediaType } : {}),
      }));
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

      // Session-kind references resolve server-side into a bounded recall
      // digest prepended as structured context; the visible prompt only loses
      // the standalone token/serialized lines the composer appended for them.
      // A mention whose session vanished (or whose recall fails) never blocks
      // the prompt — it simply contributes no digest block.
      const sessionReferences = (body.references ?? []).filter(
        (ref) =>
          ref['kind'] === 'session' && typeof ref['sessionId'] === 'string' && ref['sessionId'].trim() !== '',
      );
      if (sessionReferences.length > 0) {
        const tokensToStrip = new Set<string>();
        for (const ref of sessionReferences) {
          if (typeof ref['token'] === 'string' && ref['token'] !== '') tokensToStrip.add(ref['token']);
          if (typeof ref['serialized'] === 'string' && ref['serialized'] !== '') {
            tokensToStrip.add(ref['serialized']);
          }
        }
        if (tokensToStrip.size > 0) {
          promptText = promptText
            .split('\n')
            .filter((line) => !tokensToStrip.has(line.trim()))
            .join('\n')
            .trim();
        }
        const seenSessionIds = new Set<string>();
        const digestBlocks: string[] = [];
        for (const ref of sessionReferences) {
          if (digestBlocks.length >= 5) break;
          const refSessionId = (ref['sessionId'] as string).trim();
          if (seenSessionIds.has(refSessionId)) continue;
          seenSessionIds.add(refSessionId);
          try {
            const digest = await dirijen.sessions.recall(refSessionId);
            if (digest.markdown.trim() !== '') {
              const adapterId =
                typeof ref['adapterId'] === 'string' && ref['adapterId'].trim() !== ''
                  ? ref['adapterId'].trim()
                  : digest.adapterId;
              digestBlocks.push(
                `[Referenced session ${refSessionId} (${adapterId})]\n${digest.markdown.trim()}`,
              );
            }
          } catch {
            // Stale mention: the prompt proceeds without this digest.
          }
        }
        if (digestBlocks.length > 0) {
          promptText = [...digestBlocks, ...(promptText !== '' ? [promptText] : [])].join('\n\n');
        }
      }

      // Correlation id for optimistic reconciliation: trimmed here, echoed by
      // the runtime on prompt.submitted/steer.sent regardless of the text
      // transforms above (synthetic text, reference digest, hook rewrites).
      const clientRequestId = body.clientRequestId?.trim() ? body.clientRequestId.trim() : undefined;
      const options: PromptOpts = {
        ...(body.interactive !== undefined ? { interactive: body.interactive } : {}),
        ...(body.effort !== undefined ? { effort: body.effort } : {}),
        ...(body.onBusy !== undefined ? { onBusy: body.onBusy } : {}),
        ...(clientRequestId !== undefined ? { clientRequestId } : {}),
        timeoutMs: body.timeoutMs ?? defaultTurnTimeoutMs,
        ...(coreAttachments.length > 0 ? { attachments: coreAttachments } : {}),
        await: false,
      };

      const hasAttachmentPayload = displayAttachments.length > 0 || syntheticText;
      const afterSeq = hasAttachmentPayload ? (before.lastSeq ?? 0) : 0;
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
            const existingSnap = clientState.decorateSession(before).authSnapshot;
            const authSnapshot = existingSnap
              ? undefined
              : await resolveSessionAuthSnapshot(dirijen, before.adapterId);
            await clientState.onPromptSubmitted(id, rawText, authSnapshot);
            await runAfterHook(hooks, 'session.afterPrompt', { sessionId: id, queued: true });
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
        // Keep this scan: binding needs the `prompt.submitted` item's seq (not
        // just the head), and core's per-session index makes `history(since)`
        // a cheap O(log K) seek rather than a global log scan.
        const recent = await dirijen.events.history({ sessionId: id, since: afterSeq });
        // Prefer the correlation id: it identifies THIS submission, so
        // identical repeated prompts ("continue") cannot bind to the wrong seq.
        const matched =
          recent.find(
            (item) =>
              clientRequestId !== undefined &&
              item.stream === 'runtime' &&
              item.event.type === 'prompt.submitted' &&
              item.event.clientRequestId === clientRequestId,
          ) ??
          recent.find(
            (item) =>
              item.stream === 'runtime' &&
              item.event.type === 'prompt.submitted' &&
              item.event.text === promptText,
          );
        if (matched) {
          await pendingPrompt.bindSeq(matched.seq);
        }
      }

      const existingSnap = clientState.decorateSession(before).authSnapshot;
      const authSnapshot = existingSnap
        ? undefined
        : await resolveSessionAuthSnapshot(dirijen, before.adapterId);
      await clientState.onPromptSubmitted(id, rawText, authSnapshot);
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

      // One core call: `snapshot` projects the messages and reports the head
      // seq atomically, replacing the former messages+history double scan.
      const { messages, headSeq } = await dirijen.sessions.snapshot(id, {
        ...(limit !== undefined ? { limit } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        ...(roles && roles.length > 0 ? { roles } : {}),
      });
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
      const exportId = c.req.param('id');
      const { messages } = await runAfterHook(hooks, 'messages.beforeRespond', {
        sessionId: exportId,
        messages: await dirijen.sessions.messages(exportId),
        export: true,
      });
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
      const refs = (body.references ?? []).filter(isPromptReference);
      let saveText = body.text;
      let saveRefs = refs;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.beforeDraftSave', {
          sessionId: id,
          text: saveText,
          references: saveRefs,
        })) as { text?: string; references?: typeof saveRefs; cancel?: boolean; reason?: string };
        if (hooked?.cancel === true) {
          throw new HttpError(400, 'INVALID_BODY', hooked.reason ?? 'draft save rejected by plugin hook');
        }
        if (typeof hooked?.text === 'string') saveText = hooked.text;
        if (Array.isArray(hooked?.references)) saveRefs = hooked.references;
      }
      const saved = clientState.saveDraft(id, saveText, saveRefs);
      const { draft } = await runAfterHook(hooks, 'session.afterDraftSave', {
        sessionId: id,
        draft: saved ?? { sessionId: id, text: '', references: [], updatedAt: 0 },
      });
      return c.json(draft, 200);
    });

    app.delete('/api/sessions/:id/draft', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.get(id);
      if (hooks !== undefined) {
        const hooked = (await hooks.run('session.beforeDraftDelete', { sessionId: id })) as {
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(409, 'INVALID_STATE', hooked.reason ?? 'draft clear blocked by plugin hook');
        }
      }
      clientState.clearDraft(id);
      await runAfterHook(hooks, 'session.afterDraftDelete', { sessionId: id });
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
