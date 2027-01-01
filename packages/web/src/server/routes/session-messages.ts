/**
 * Session prompt execution, message/history/export projection, drafts, and prompt history routes.
 */

import { type Dirijen, errorMessage, type PromptOpts, type Turn } from '@dirijen/protocol';
import { onBusyFor } from '@dirijen/runtime';
import type { SessionAuthSnapshot } from '@dirijen/web-sdk';
import { takeDelegationResults } from '../coordination/delegation-results.ts';
import { HttpError } from '../http.ts';
import {
  createMemoryPromptRequestStore,
  createPromptRequestCoordinator,
  fingerprintPromptRequest,
  type PromptAcceptedResponse,
  PromptRequestConflictError,
  PromptRequestOwnershipError,
} from '../prompt-requests.ts';
import {
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  type WireModule,
  type WireServices,
} from '../router.ts';
import { toMarkdown } from '../transcript-markdown.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import { bindSubmittedPromptSeq, prepareInboundPromptContext } from './prompt-context.ts';
import {
  messagesQuerySchema,
  nativeHistoryQuerySchema,
  parseDraftReferences,
  promptHistoryQuerySchema,
  promptSchema,
  updateDraftSchema,
} from './session-schemas.ts';

type EarlyPromptResult =
  | { readonly kind: 'queued' }
  | { readonly kind: 'turn'; readonly turn: Turn }
  | { readonly kind: 'error'; readonly error: unknown };

/**
 * Resolve a `prompt()` call that may have been queued behind a running turn.
 *
 * The runtime `sessions.prompt` contract returns `Promise<Turn>`, which
 * settles in the current microtask turn when it starts immediately (or fails
 * validation/state checks), and stays pending when enqueued in the FIFO queue
 * until the running turn drains. Waiting one microtask checkpoint avoids a
 * `setImmediate` timer race while still handling late queue rejections so
 * they cancel the optimistic prompt instead of leaking unhandled rejections.
 */
function settlePromptOrQueued(call: Promise<Turn>, onLateError: () => void): Promise<EarlyPromptResult> {
  let reported = false;
  const observed = call.then(
    (turn): EarlyPromptResult => ({ kind: 'turn', turn }),
    (error: unknown): EarlyPromptResult => {
      if (reported) onLateError();
      return { kind: 'error', error };
    },
  );
  const queued = Promise.resolve().then((): EarlyPromptResult => {
    reported = true;
    return { kind: 'queued' };
  });
  return Promise.race([observed, queued]);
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

const nextQueuedGrantKey = (() => {
  let counter = 0;
  return (sessionId: string): string => {
    counter += 1;
    return `${sessionId}:queued-grant:${counter}`;
  };
})();

function reportAcceptedPromptFailure(
  services: WireServices,
  sessionId: string,
  stage: string,
  error: unknown,
): void {
  services.logBuffer.push({
    level: 'error',
    source: 'web',
    message: `accepted prompt ${stage} failed`,
    data: { sessionId, error: errorMessage(error) },
  });
}

function throwPromptRequestHttpError(error: unknown): never {
  if (error instanceof PromptRequestConflictError) {
    throw new HttpError(409, 'CONFLICT', error.message);
  }
  if (error instanceof PromptRequestOwnershipError) {
    throw new HttpError(409, 'INVALID_STATE', error.message);
  }
  throw error;
}

export const sessionMessageRoutes: WireModule = {
  name: 'session-messages',
  register(app, services) {
    const { dirijen, clientState, defaultAttentionTimeoutMs, hooks, coordination, pluginManager } = services;
    const promptRequests =
      services.promptRequests ?? createPromptRequestCoordinator(createMemoryPromptRequestStore());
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

      const clientRequestId = body.clientRequestId?.trim() ? body.clientRequestId.trim() : undefined;
      const executePrompt = async (): Promise<PromptAcceptedResponse> => {
        const before = await dirijen.sessions.get(id);
        const { coreAttachments, displayAttachments } =
          attachmentInputs.length > 0
            ? await clientState.attachments.resolvePromptInputs(attachmentInputs)
            : { coreAttachments: [], displayAttachments: [] };
        const syntheticAttachmentText = rawText.trim() === '' && coreAttachments.length > 0;
        let promptText = syntheticAttachmentText ? 'See attached.' : rawText;
        const beforePrompt = await runBeforeHook(
          hooks,
          'session.beforePrompt',
          { sessionId: id, text: promptText },
          { status: 409, code: 'INVALID_STATE', reason: 'prompt rejected by plugin hook' },
        );
        promptText = beforePrompt.text;
        const onBusy = onBusyFor(promptText, body.onBusy);

        const queueForBusy = onBusy === 'queue' && before.state === 'working';
        const pluginGrantPlacement = queueForBusy
          ? {
              kind: 'queue' as const,
              requestId: clientRequestId ?? nextQueuedGrantKey(id),
            }
          : onBusy === 'steer' && before.state === 'working'
            ? { kind: 'merge' as const }
            : { kind: 'stage' as const };

        const prepared = await prepareInboundPromptContext({
          dirijen,
          clientState,
          session: before,
          text: promptText,
          initialSyntheticText: syntheticAttachmentText,
          references: body.references,
          coreAttachments,
          displayAttachments,
          recallBody: body.recall,
          ...(hooks !== undefined ? { hooks } : {}),
          ...(coordination !== undefined ? { coordination } : {}),
          ...(pluginManager !== undefined ? { pluginDispatcher: pluginManager.agentToolDispatcher } : {}),
          pluginGrantPlacement,
          ...(services.fs !== undefined ? { fs: services.fs } : {}),
          mode: 'prompt',
        });
        promptText = prepared.text;

        // Correlation id for optimistic reconciliation: trimmed here, echoed by
        // the runtime on prompt.submitted/steer.sent regardless of the text
        // transforms above (synthetic text, reference digest, hook rewrites).
        const timeoutMs = body.timeoutMs ?? defaultAttentionTimeoutMs;
        const delegated = await takeDelegationResults({
          coordination,
          dirijen,
          clientState,
          sessionId: id,
          text: promptText,
        });
        const referencedContext = [delegated.block, prepared.referencedContext]
          .filter((part): part is string => part !== undefined)
          .join('\n\n');
        const options: PromptOpts = {
          ...(body.interactive !== undefined ? { interactive: body.interactive } : {}),
          ...(body.effort !== undefined ? { effort: body.effort } : {}),
          ...(onBusy !== undefined ? { onBusy } : {}),
          ...(clientRequestId !== undefined ? { clientRequestId } : {}),
          ...(timeoutMs > 0 ? { timeoutMs } : {}),
          ...(coreAttachments.length > 0 ? { attachments: coreAttachments } : {}),
          ...(prepared.contextRefs.length > 0 ? { context: [...prepared.contextRefs] } : {}),
          ...(referencedContext !== '' ? { referencedContext } : {}),
          ...(prepared.recallOption !== undefined ? { recall: prepared.recallOption } : {}),
          await: false,
        };

        const { hasAttachmentPayload, afterSeq, pendingPrompt } = prepared;

        // Persist client-visible submission metadata exactly once before dispatch.
        // A failing journal or metadata write therefore cannot execute the prompt.
        const existingSnap = clientState.decorateSession(before).authSnapshot;
        const authSnapshot = existingSnap
          ? undefined
          : await resolveSessionAuthSnapshot(dirijen, before.adapterId);
        await clientState.onPromptSubmitted(id, rawText, authSnapshot);

        let result: { readonly kind: 'queued' } | { readonly kind: 'turn'; readonly turn: Turn };
        try {
          if (queueForBusy) {
            const early = await settlePromptOrQueued(dirijen.sessions.prompt(id, promptText, options), () => {
              delegated.release();
              prepared.rollback.rollback();
              pendingPrompt.cancel();
            });
            if (early.kind === 'error') throw early.error;
            result = early;
          } else {
            result = { kind: 'turn', turn: await dirijen.sessions.prompt(id, promptText, options) };
          }
        } catch (error) {
          delegated.release();
          prepared.rollback.rollback();
          pendingPrompt.cancel();
          throw error;
        }

        // The runtime has accepted irreversible work at this point. Later
        // attachment/metadata/observer failures must be reported, not turned into
        // a 500 that invites the client to execute the same prompt a second time.
        if (result.kind === 'turn' && hasAttachmentPayload) {
          try {
            await bindSubmittedPromptSeq(dirijen, pendingPrompt, {
              sessionId: id,
              afterSeq,
              text: promptText,
              clientRequestId,
              eventTypes: ['prompt.submitted', 'steer.sent'],
            });
          } catch (error) {
            reportAcceptedPromptFailure(services, id, 'attachment binding', error);
          }
        }

        let finalTurn = result.kind === 'turn' ? result.turn : undefined;
        try {
          const afterPrompt = await runAfterHook(
            hooks,
            'session.afterPrompt',
            result.kind === 'queued' ? { sessionId: id, queued: true } : { sessionId: id, turn: result.turn },
          );
          if (result.kind === 'turn') finalTurn = afterPrompt.turn ?? result.turn;
        } catch (error) {
          reportAcceptedPromptFailure(services, id, 'afterPrompt hook', error);
        }

        if (result.kind === 'queued') {
          return { sessionId: id, queued: true, accepted: true, state: before.state };
        }

        let state: string = before.state;
        try {
          state = clientState.decorateSession(await dirijen.sessions.get(id)).state;
        } catch (error) {
          reportAcceptedPromptFailure(services, id, 'response snapshot', error);
        }
        return {
          sessionId: id,
          turnId: finalTurn?.id ?? result.turn.id,
          accepted: true,
          state,
        };
      };

      if (clientRequestId === undefined) return c.json(await executePrompt(), 202);
      try {
        const execution = await promptRequests.execute({
          sessionId: id,
          clientRequestId,
          fingerprint: fingerprintPromptRequest({ sessionId: id, body, defaultAttentionTimeoutMs }),
          run: executePrompt,
        });
        if (execution.commitError !== undefined) {
          reportAcceptedPromptFailure(services, id, 'request-journal commit', execution.commitError);
        }
        return c.json(execution.response, 202);
      } catch (error) {
        return throwPromptRequestHttpError(error);
      }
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
      const { messages, headSeq, truncated } = await dirijen.sessions.snapshot(id, {
        ...(limit !== undefined ? { limit } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        ...(roles && roles.length > 0 ? { roles } : {}),
      });
      c.header('x-dirijen-seq', String(headSeq));
      if (truncated === true) c.header('x-dirijen-truncated', '1');
      const { messages: hookedMessages } = await runBeforeHook(
        hooks,
        'messages.beforeRespond',
        { sessionId: id, messages },
        { status: 409, code: 'INVALID_STATE', reason: 'message response blocked by plugin hook' },
      );
      return c.json(clientState.decorateMessages(id, hookedMessages), 200);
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
      const { messages } = await runBeforeHook(
        hooks,
        'messages.beforeRespond',
        {
          sessionId: exportId,
          messages: await dirijen.sessions.messages(exportId),
          export: true,
        },
        { status: 409, code: 'INVALID_STATE', reason: 'message response blocked by plugin hook' },
      );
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
      const refs = parseDraftReferences(body.references ?? []);
      const beforeDraftSave = await runBeforeHook(
        hooks,
        'session.beforeDraftSave',
        { sessionId: id, text: body.text, references: refs },
        { status: 400, code: 'INVALID_BODY', reason: 'draft save rejected by plugin hook' },
      );
      const saved = clientState.saveDraft(id, beforeDraftSave.text, beforeDraftSave.references);
      const { draft } = await runAfterHook(hooks, 'session.afterDraftSave', {
        sessionId: id,
        draft: saved ?? { sessionId: id, text: '', references: [], updatedAt: 0 },
      });
      return c.json(draft, 200);
    });

    app.delete('/api/sessions/:id/draft', async (c) => {
      const id = c.req.param('id');
      await dirijen.sessions.get(id);
      await runBeforeHook(
        hooks,
        'session.beforeDraftDelete',
        { sessionId: id },
        { status: 409, code: 'INVALID_STATE', reason: 'draft clear blocked by plugin hook' },
      );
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
