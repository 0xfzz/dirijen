/**
 * The agent's half of a hand-over: give a chat the person named its task.
 */

import { CoordError } from '../types.ts';
import { paramString } from './params.ts';
import type { CoordMethodDef } from './types.ts';

export const COORD_DELEGATION_METHODS: Readonly<Record<string, CoordMethodDef>> = {
  'delegations.handover': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const targetSessionId = paramString(params, 'to', { required: true }).trim();
      const brief = paramString(params, 'brief', { required: true });
      // The source is the caller's own chat, never an argument.
      const sourceSessionId = ctx.service.store.getParticipant(claims.subjectId)?.sessionId;
      if (sourceSessionId === null || sourceSessionId === undefined) {
        throw new CoordError('UNAUTHORISED', 'only a chat can hand over a task');
      }
      const { id, state, error } = await ctx.service.delegations.handOver({
        sourceSessionId,
        targetSessionId,
        brief,
      });
      return { delegationId: id, to: targetSessionId, state, ...(error === null ? {} : { error }) };
    },
  },
};
