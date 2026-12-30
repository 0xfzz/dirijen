/**
 * Single-request boot snapshot: the info, sessions, workspaces, and panes
 * payloads the client needs on first load, each exactly as the individual
 * unfiltered endpoints return them.
 */

import type { WireModule } from '../router.ts';
import { buildServerInfo } from './server-info.ts';

export const bootstrapRoutes: WireModule = {
  name: 'bootstrap',
  register(app, { dirijen, clientState, version, startedAt, cwd, defaultAttentionTimeoutMs, harnesses }) {
    app.get('/api/bootstrap', async (c) => {
      const [adapterInfos, coreSessions] = await Promise.all([
        dirijen.adapters.list(),
        dirijen.sessions.list({}),
      ]);
      const info = buildServerInfo(adapterInfos, {
        version,
        startedAt,
        cwd,
        defaultAttentionTimeoutMs,
        harnesses,
      });
      return c.json({
        info,
        sessions: clientState.listSessions(coreSessions, {}),
        workspaces: clientState.listWorkspaces(),
        panes: clientState.listPanes(),
      });
    });
  },
};
