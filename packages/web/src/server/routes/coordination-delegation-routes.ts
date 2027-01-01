/**
 * `/api/coordination/delegations` — a person hands a task to an existing chat.
 * There is deliberately no broker method beside these: an agent's lease cannot
 * create a delegation.
 */
import type { CoordService } from '@dirijen/coordination';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { runCoordRoute } from '../coordination/http-errors.ts';
import { parseJsonBody, parseQuery } from '../router.ts';

const id = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200));

const createDelegationSchema = v.object({
  sourceSessionId: id,
  targetSessionId: id,
  clientRequestId: id,
  brief: v.string(),
  includeContext: v.optional(v.boolean()),
});

const listDelegationsSchema = v.object({ sessionId: v.optional(id) });

export function registerDelegationRoutes(app: Hono, service: CoordService): void {
  app.post('/api/coordination/delegations', async (c) => {
    const body = await parseJsonBody(c, createDelegationSchema);
    return runCoordRoute(async () => {
      const delegation = await service.delegations.create({
        sourceSessionId: body.sourceSessionId,
        targetSessionId: body.targetSessionId,
        clientRequestId: body.clientRequestId,
        brief: body.brief,
        ...(body.includeContext !== undefined ? { includeContext: body.includeContext } : {}),
      });
      return c.json({ delegation }, 201);
    });
  });

  app.get('/api/coordination/delegations', async (c) => {
    const { sessionId } = parseQuery(c, listDelegationsSchema);
    return runCoordRoute(async () => c.json({ delegations: service.delegations.list(sessionId) }));
  });

  app.post('/api/coordination/delegations/:id/cancel', async (c) => {
    const delegationId = c.req.param('id');
    return runCoordRoute(async () => c.json({ delegation: await service.delegations.cancel(delegationId) }));
  });
}
