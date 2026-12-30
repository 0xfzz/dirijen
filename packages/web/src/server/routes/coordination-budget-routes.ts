/**
 * `/api/coordination/runs/:rootId/budget` — a person reads a run's spend and
 * changes its limit. Deliberately without a plugin hook that could rewrite the
 * request: only the operator may raise a limit. Plugins observe `run.budget`
 * journal events instead.
 */
import type { CoordService, ParticipantId } from '@dirijen/coordination';
import type { Hono } from 'hono';
import { runCoordRoute } from '../coordination/http-errors.ts';
import { runBudgetSchema } from '../coordination/schemas.ts';
import { parseJsonBody } from '../router.ts';

export function registerRunBudgetRoutes(app: Hono, service: CoordService): void {
  app.get('/api/coordination/runs/:rootId/budget', async (c) => {
    const rootId = c.req.param('rootId') as ParticipantId;
    return runCoordRoute(async () => {
      await service.budgets.sync(rootId);
      return c.json({ budget: service.budgets.status(rootId) });
    });
  });

  app.put('/api/coordination/runs/:rootId/budget', async (c) => {
    const rootId = c.req.param('rootId') as ParticipantId;
    const body = await parseJsonBody(c, runBudgetSchema);
    return runCoordRoute(async () =>
      c.json({ budget: await service.budgets.setRunBudget(rootId, body, 'web') }),
    );
  });
}
