/**
 * Session prompt execution, message/history/export projection, drafts, and prompt history routes.
 */

import type { Dirijen, PromptContextReference, PromptOpts, Turn } from '@dirijen/protocol';
import type { PromptReference, SessionAuthSnapshot } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';
import { toMarkdown } from '../transcript-markdown.ts';
import { runAfterHook } from './hook-seams.ts';
import {
  bindSubmittedPromptSeq,
  materializeSessionContextReferences,
  recallOptionFromBody,
} from './prompt-context.ts';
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
      const referenceInputs = body.references ?? [];
      if (rawText.trim() === '' && attachmentInputs.length === 0 && referenceInputs.length === 0) {
        throw new HttpError(
          400,
          'INVALID_BODY',
          "prompt requires non-blank 'text', 'attachments', or 'references'",
        );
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

      // Session-kind references resolve server-side as explicit context
      // references carried by PromptOpts.context; the runtime recalls only
      // those mentioned sessions. The visible prompt only loses standalone token lines.
      const resolvedContext = await materializeSessionContextReferences(
        dirijen,
        clientState,
        before,
        promptText,
        body.references,
      );
      promptText = resolvedContext.text;
      const isSynthetic = syntheticText || resolvedContext.syntheticSessionText;
      const sessionMentions = resolvedContext.sessionMentions;
      const promptReferences = resolvedContext.promptReferences;
      const contextRefs = resolvedContext.contextRefs;
      let recallOption: PromptOpts['recall'] = recallOptionFromBody(body.recall);
      if (recallOption === undefined) {
        const stored =
          typeof clientState.getRecallConfig === 'function' ? clientState.getRecallConfig() : undefined;
        if (stored !== undefined && typeof stored === 'object' && Object.keys(stored).length > 0) {
          recallOption = stored;
        }
      }

      if (hooks !== undefined) {
        try {
          const hooked = (await hooks.run('recall.beforeInject', {
            sessionId: id,
            text: promptText,
            references: [...contextRefs],
            ...(recallOption !== undefined ? { recall: recallOption } : {}),
          })) as
            | {
                cancel?: boolean;
                references?: unknown[];
                recall?: PromptOpts['recall'];
              }
            | undefined;
          if (hooked?.cancel === true) {
            contextRefs.length = 0;
          } else {
            if (Array.isArray(hooked?.references)) {
              const seenRefs = new Set<string>();
              const nextRefs: PromptContextReference[] = [];
              for (const raw of hooked.references) {
                if (typeof raw !== 'object' || raw === null) continue;
                const record = raw as Record<string, unknown>;
                const refSessionId =
                  typeof record['sessionId'] === 'string' ? record['sessionId'].trim() : '';
                if (refSessionId === '' || seenRefs.has(refSessionId)) continue;
                seenRefs.add(refSessionId);
                const refView = record['view'];
                const refQuery = record['query'];
                const refGrep = record['grep'];
                const refMaxTokens = record['maxTokens'];
                nextRefs.push({
                  sessionId: refSessionId,
                  ...(refView === 'full' ||
                  refView === 'brief' ||
                  refView === 'adaptive' ||
                  refView === 'transposed'
                    ? { view: refView }
                    : {}),
                  ...(typeof refQuery === 'string' && refQuery !== '' ? { query: refQuery } : {}),
                  ...(typeof refGrep === 'string' && refGrep !== '' ? { grep: refGrep } : {}),
                  ...(typeof refMaxTokens === 'number' && Number.isFinite(refMaxTokens)
                    ? { maxTokens: refMaxTokens }
                    : {}),
                });
              }
              contextRefs.length = 0;
              contextRefs.push(...nextRefs);
            }
            if (hooked?.recall !== undefined) recallOption = hooked.recall;
          }
        } catch {
          // Hook failure fails open: the prompt still proceeds without recall.
          contextRefs.length = 0;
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
        ...(contextRefs.length > 0 ? { context: contextRefs } : {}),
        ...(resolvedContext.referencedContext !== undefined
          ? { referencedContext: resolvedContext.referencedContext }
          : {}),
        ...(recallOption !== undefined ? { recall: recallOption } : {}),
        await: false,
      };

      const hasAttachmentPayload =
        displayAttachments.length > 0 ||
        isSynthetic ||
        sessionMentions.length > 0 ||
        promptReferences.length > 0;
      const afterSeq = hasAttachmentPayload ? (before.lastSeq ?? 0) : 0;
      const pendingPrompt = clientState.preparePromptAttachments(
        id,
        afterSeq,
        promptText,
        displayAttachments,
        isSynthetic,
        sessionMentions,
        promptReferences,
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
        await bindSubmittedPromptSeq(dirijen, pendingPrompt, {
          sessionId: id,
          afterSeq,
          text: promptText,
          clientRequestId,
          eventTypes: ['prompt.submitted', 'steer.sent'],
        });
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
