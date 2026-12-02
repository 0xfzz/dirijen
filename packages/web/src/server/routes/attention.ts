/**
 * Pending attention queue and response submission routes.
 */

import { ATTENTION_KINDS, type AttentionKind, type AttentionOutcome } from '@dirijen/core';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';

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

export const attentionRoutes: WireModule = {
  name: 'attention',
  register(app, { dirijen }) {
    app.get('/api/attention', async (c) => {
      const q = parseQuery(c, attentionQuerySchema);
      const pending = !(q.pending === 'false' || q.pending === '0');
      let kind: AttentionKind | undefined;
      if (q.kind !== undefined && q.kind !== '') {
        if (!ATTENTION_KINDS.includes(q.kind as AttentionKind)) {
          throw new HttpError(400, 'INVALID_BODY', `invalid attention kind '${q.kind}'`);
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

      let sessionId = body.sessionId;
      let generation = body.generation;
      if (sessionId === undefined || generation === undefined) {
        const known = await dirijen.attention.list({ pending: false });
        const found = known.find((item) => item.id === requestId);
        if (!found) {
          throw new HttpError(404, 'ATTENTION_INVALID', `unknown attention request '${requestId}'`);
        }
        sessionId ??= found.sessionId;
        generation ??= found.generation;
      }

      const acceptance = await dirijen.attention.answer(sessionId, requestId, generation, outcome);
      return c.json({ acceptance, requestId, sessionId }, 200);
    });
  },
};
