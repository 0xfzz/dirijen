/**
 * `PUT /api/plugins/:id/agent-mode`: the one place a user switches a plugin between needing a
 * mention and being usable on its own. A mode that would make two Auto plugins hold the same
 * job is refused here, so the user settles every collision once, visibly.
 */

import { autoModeProblem, PLUGIN_AUTO_MODES } from '@dirijen/web-sdk';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { HttpError } from '../../http.ts';
import type { PluginManager } from '../../plugins/manager.ts';
import { parseJsonBody } from '../../router.ts';
import { autoInputsFrom } from './plugin-auto.ts';

const agentModeBodySchema = v.object({ mode: v.picklist(PLUGIN_AUTO_MODES) });

export function registerPluginAutoRoutes(app: Hono, manager: PluginManager): void {
  app.put('/api/plugins/:id/agent-mode', async (c) => {
    const store = manager.agentToolDispatcher.autoModes;
    if (store === undefined)
      throw new HttpError(503, 'INVALID_STATE', 'Auto mode is unavailable in this host');
    const id = c.req.param('id');
    const { mode } = await parseJsonBody(c, agentModeBodySchema);
    const guided = await manager.agentToolDispatcher.guide({});
    if (!guided.ok || !('plugins' in guided)) {
      throw new HttpError(503, 'INVALID_STATE', 'plugin discovery is unavailable in this host');
    }
    if (!guided.plugins.some((plugin) => plugin.id === id)) {
      throw new HttpError(404, 'PLUGIN_NOT_FOUND', `plugin '${id}' is not an active agent:tools plugin`);
    }
    const problem = autoModeProblem(autoInputsFrom(guided.plugins, store.all()), id, mode);
    if (problem !== undefined) throw new HttpError(409, 'INVALID_STATE', problem);
    await store.set(id, mode);
    return c.json({ id, mode }, 200);
  });
}
