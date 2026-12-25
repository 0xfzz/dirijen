/**
 * Session-scoped Git history, status, patch, and blob inspection routes.
 */

import { isRepoPath } from '@dirijen/web-sdk';
import { createGitPanelReader, GIT_PANEL_MAX_PATCH_PATHS } from '../git/git-panel.ts';
import { HttpError } from '../http.ts';
import { parseGitScopeQuery, type WireModule } from '../router.ts';

export const sessionGitRoutes: WireModule = {
  name: 'session-git',
  register(app, services) {
    const { dirijen } = services;
    const git =
      services.git ??
      createGitPanelReader({
        ...(services.fs !== undefined ? { fs: services.fs } : {}),
      });
    app.get('/api/sessions/:id/git/context', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await git.context(session.cwd), 200);
    });

    app.get('/api/sessions/:id/git/history', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      return c.json(await git.history(session.cwd), 200);
    });

    app.get('/api/sessions/:id/git/status', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const scope = parseGitScopeQuery(session.id, c.req.query('mode'), c.req.query('commit'));
      return c.json(await git.status(session.cwd, scope), 200);
    });

    app.get('/api/sessions/:id/git/patch', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const scope = parseGitScopeQuery(session.id, c.req.query('mode'), c.req.query('commit'));
      const paths = (c.req.queries('path') ?? []).filter(isRepoPath).slice(0, GIT_PANEL_MAX_PATCH_PATHS);
      if (paths.length === 0) {
        throw new HttpError(400, 'INVALID_QUERY', 'at least one valid repo path is required');
      }
      return c.json(await git.patches(session.cwd, scope, paths), 200);
    });

    app.get('/api/sessions/:id/git/blob', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const scope = parseGitScopeQuery(session.id, c.req.query('mode'), c.req.query('commit'));
      const path = c.req.query('path') ?? '';
      const side = c.req.query('side');
      if (!isRepoPath(path) || (side !== 'old' && side !== 'new')) {
        throw new HttpError(400, 'INVALID_QUERY', 'path and side are required');
      }
      return c.json(await git.blob(session.cwd, side, path, scope), 200);
    });
  },
};
