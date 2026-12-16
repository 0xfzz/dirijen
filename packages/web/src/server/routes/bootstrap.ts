/**
 * Single-request boot snapshot: the info, sessions, workspaces, and panes
 * payloads the client needs on first load, each exactly as the individual
 * unfiltered endpoints return them.
 */

import { CONTRACT_VERSION } from '@dirijen/protocol';
import { decorateAdapterInfo } from '../client-state.ts';
import type { WireModule } from '../router.ts';

export const bootstrapRoutes: WireModule = {
  name: 'bootstrap',
  register(app, { dirijen, clientState, version, cwd, harnesses }) {
    app.get('/api/bootstrap', async (c) => {
      const [adapterInfos, coreSessions] = await Promise.all([
        dirijen.adapters.list(),
        dirijen.sessions.list({}),
      ]);
      const adapters = adapterInfos.map((adapterInfo) => {
        const decorated = decorateAdapterInfo(adapterInfo);
        return harnesses === undefined ? decorated : harnesses.decorate(decorated);
      });
      return c.json({
        info: {
          name: '@dirijen/web',
          version,
          contractVersion: CONTRACT_VERSION,
          cwd,
          adapters,
        },
        sessions: clientState.listSessions(coreSessions, {}),
        workspaces: clientState.listWorkspaces(),
        panes: clientState.listPanes(),
      });
    });
  },
};
