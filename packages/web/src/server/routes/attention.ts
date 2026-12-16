/**
 * Pending attention queue and response submission routes.
 */

import {
  ATTENTION_KINDS,
  type AttentionKind,
  type AttentionOutcome,
  type AttentionRequest,
} from '@dirijen/protocol';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseQuery, statusForErrorCode, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const attentionQuerySchema = v.object({
  sessionId: v.optional(v.string()),
  kind: v.optional(v.string()),
  pending: v.optional(v.string()),
});

const answerAttentionSchema = v.object({
  optionId: v.optional(v.string()),
  answers: v.optional(v.record(v.string(), v.union([v.string(), v.array(v.string())]))),
  type: v.optional(
    v.picklist([
      'selected',
      'answers',
      'submitted',
      'approved',
      'rejected',
      'cancelled',
      'timed_out',
      'deferred',
    ]),
  ),
  values: v.optional(v.record(v.string(), v.unknown())),
  input: v.optional(v.unknown()),
  sessionId: v.optional(v.string()),
  generation: v.optional(v.number()),
});

function buildAttentionOutcome(body: v.InferOutput<typeof answerAttentionSchema>): AttentionOutcome {
  if (body.type === 'selected' || (!body.type && body.optionId !== undefined)) {
    if (!body.optionId) {
      throw new HttpError(400, 'INVALID_BODY', "'optionId' is required for selected outcome");
    }
    return { type: 'selected', optionId: body.optionId };
  }
  if (body.type === 'answers' || (!body.type && body.answers !== undefined)) {
    const values = body.answers ?? (body.values as Record<string, string | string[]> | undefined);
    if (!values) {
      throw new HttpError(400, 'INVALID_BODY', "'answers' is required for answers outcome");
    }
    return { type: 'answers', values };
  }
  if (body.type === 'submitted') {
    return { type: 'submitted', values: body.values ?? {} };
  }
  if (body.type === 'approved') {
    return body.input !== undefined ? { type: 'approved', input: body.input } : { type: 'approved' };
  }
  if (
    body.type === 'rejected' ||
    body.type === 'cancelled' ||
    body.type === 'timed_out' ||
    body.type === 'deferred'
  ) {
    return { type: body.type };
  }
  throw new HttpError(400, 'INVALID_BODY', 'valid attention outcome is required');
}

function optionLabelFor(
  options: readonly { id: string; label: string }[] | undefined,
  optionId: string,
): string {
  return options?.find((opt) => opt.id === optionId)?.label ?? optionId;
}

/**
 * Format an accepted `turn-ending` response as the follow-up user prompt that
 * delivers the human's answer back to the agent on the next turn.
 */
function formatTurnEndingAnswerPrompt(request: AttentionRequest, outcome: AttentionOutcome): string | null {
  if (outcome.type === 'selected') {
    return optionLabelFor(request.options, outcome.optionId);
  }
  if (outcome.type === 'submitted') {
    return JSON.stringify(outcome.values, null, 2);
  }
  if (outcome.type !== 'answers') return null;

  const questions = request.questions ?? [];
  if (questions.length > 0) {
    const parts: string[] = [];
    for (const [index, question] of questions.entries()) {
      const raw = outcome.values[question.id];
      if (raw === undefined) continue;
      const formatted = Array.isArray(raw)
        ? raw.map((id) => optionLabelFor(question.options, id)).join(', ')
        : optionLabelFor(question.options, raw);
      if (formatted.trim() === '') continue;
      if (questions.length === 1) return formatted;
      parts.push(`${index + 1}. ${question.prompt}\nAnswer: ${formatted}`);
    }
    if (parts.length > 0) return parts.join('\n\n');
  }

  const fallback = Object.entries(outcome.values)
    .map(([key, val]) => `${key}: ${Array.isArray(val) ? val.join(', ') : val}`)
    .filter((line) => line.trim() !== '')
    .join('\n');
  return fallback !== '' ? fallback : null;
}

export const attentionRoutes: WireModule = {
  name: 'attention',
  register(app, { dirijen, clientState, hooks }) {
    app.get('/api/attention', async (c) => {
      const q = parseQuery(c, attentionQuerySchema);
      const pending = !(q.pending === 'false' || q.pending === '0');
      let kind: AttentionKind | undefined;
      if (q.kind !== undefined && q.kind !== '') {
        if (!ATTENTION_KINDS.includes(q.kind as AttentionKind)) {
          throw new HttpError(400, 'INVALID_QUERY', `invalid attention kind '${q.kind}'`);
        }
        kind = q.kind as AttentionKind;
      }
      const list = await dirijen.attention.list({
        ...(q.sessionId ? { sessionId: q.sessionId } : {}),
        ...(kind ? { kind } : {}),
        pending,
      });
      return c.json(list, 200);
    });

    app.post('/api/attention/:requestId/answer', async (c) => {
      const requestId = c.req.param('requestId');
      const body = await parseJsonBody(c, answerAttentionSchema);
      const outcome = buildAttentionOutcome(body);

      const known = await dirijen.attention.list({ pending: false });
      const found = known.find((item) => item.id === requestId);

      let sessionId = body.sessionId;
      let generation = body.generation;
      if (sessionId === undefined || generation === undefined) {
        if (!found) {
          throw new HttpError(
            statusForErrorCode('ATTENTION_INVALID'),
            'ATTENTION_INVALID',
            `unknown attention request '${requestId}'`,
          );
        }
        sessionId ??= found.sessionId;
        generation ??= found.generation;
      }

      let finalOutcome = outcome;
      if (hooks !== undefined) {
        const hooked = (await hooks.run('attention.beforeAnswer', {
          requestId,
          sessionId,
          outcome: finalOutcome,
        })) as { outcome?: typeof finalOutcome; cancel?: boolean; reason?: string };
        if (hooked?.cancel === true) {
          throw new HttpError(
            409,
            'INVALID_STATE',
            hooked.reason ?? 'attention answer blocked by plugin hook',
          );
        }
        if (hooked?.outcome !== undefined) finalOutcome = hooked.outcome;
      }
      const acceptance = await dirijen.attention.answer(sessionId, requestId, generation, finalOutcome);
      if (hooks !== undefined) {
        await hooks.run('attention.afterAnswer', { requestId, sessionId, outcome: finalOutcome, acceptance });
      }
      if (acceptance === 'accepted' && found?.behaviour === 'turn-ending') {
        const nextPrompt = formatTurnEndingAnswerPrompt(found, finalOutcome);
        if (nextPrompt !== null) {
          const { text } = await runBeforeHook(
            hooks,
            'session.beforePrompt',
            { sessionId, text: nextPrompt, source: 'attention' },
            { status: 409, code: 'INVALID_STATE', reason: 'prompt rejected by plugin hook' },
          );
          const liveSession = await dirijen.sessions.get(sessionId);
          const isBusy = liveSession.state === 'working' || liveSession.state === 'starting';
          const promptPromise = dirijen.sessions.prompt(sessionId, text, {
            await: false,
            onBusy: 'queue',
          });
          if (isBusy) {
            void promptPromise
              .then(async (turn) => {
                await clientState.onPromptSubmitted(sessionId);
                await runAfterHook(hooks, 'session.afterPrompt', {
                  sessionId,
                  turn,
                  source: 'attention',
                });
              })
              .catch(() => {});
          } else {
            const turn = await promptPromise;
            await clientState.onPromptSubmitted(sessionId);
            await runAfterHook(hooks, 'session.afterPrompt', { sessionId, turn, source: 'attention' });
          }
        }
      }
      return c.json({ acceptance, requestId, sessionId }, 200);
    });
  },
};
