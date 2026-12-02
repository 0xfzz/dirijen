/**
 * Multi-folder workspace CRUD and linked git-worktree management routes.
 */

import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { parseJsonBody, requireDirectory, type WireModule } from '../router.ts';

const createWorkspaceSchema = v.object({
  cwd: v.optional(v.string()),
  folders: v.optional(v.array(v.string())),
  name: v.optional(v.string()),
});

const updateWorkspaceSchema = v.object({
  name: v.optional(v.string()),
  cwd: v.optional(v.string()),
  folders: v.optional(v.array(v.string())),
});

const createWorktreeSchema = v.object({
  repoCwd: v.optional(v.string()),
  branch: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
  baseBranch: v.optional(v.string()),
});

const deleteWorktreeSchema = v.object({
  worktreeCwd: v.optional(v.string()),
  force: v.optional(v.boolean()),
});

export const workspaceRoutes: WireModule = {
  name: 'workspaces',
  register(app, { clientState }) {
    app.get('/api/workspaces', async (c) => c.json(await clientState.resolveWorkspaces()));

    app.get('/api/workspaces/:id', async (c) =>
      c.json(await clientState.resolveWorkspace(c.req.param('id'))),
    );

    app.post('/api/workspaces', async (c) => {
      const body = await parseJsonBody(c, createWorkspaceSchema);
      const candidates = [...(body.cwd ? [body.cwd] : []), ...(body.folders ?? [])];
      if (candidates.length === 0) {
        throw new HttpError(400, 'INVALID_BODY', "workspace requires 'cwd' or non-empty 'folders'");
      }
      for (const dir of candidates) await requireDirectory(dir);

      const created = await clientState.createWorkspace({
        ...(body.cwd !== undefined ? { cwd: body.cwd } : {}),
        ...(body.folders !== undefined ? { folders: body.folders } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
      });
      return c.json(created, 201);
    });

    app.patch('/api/workspaces/:id', async (c) => {
      const body = await parseJsonBody(c, updateWorkspaceSchema);
      const candidates = [...(body.cwd ? [body.cwd] : []), ...(body.folders ?? [])];
      for (const dir of candidates) await requireDirectory(dir);

      const updated = await clientState.updateWorkspace(c.req.param('id'), {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.cwd !== undefined ? { cwd: body.cwd } : {}),
        ...(body.folders !== undefined ? { folders: body.folders } : {}),
      });
      return c.json(updated, 200);
    });

    app.delete('/api/workspaces/:id', async (c) => {
      await clientState.deleteWorkspace(c.req.param('id'));
      return c.body(null, 204);
    });

    app.post('/api/workspaces/:id/worktrees', async (c) => {
      const body = await parseJsonBody(c, createWorktreeSchema);
      if (body.repoCwd !== undefined) await requireDirectory(body.repoCwd);
      const result = await clientState.createWorkspaceWorktree(c.req.param('id'), {
        ...(body.repoCwd !== undefined ? { repoCwd: body.repoCwd } : {}),
        branch: body.branch,
        ...(body.baseBranch !== undefined ? { baseBranch: body.baseBranch } : {}),
      });
      return c.json(result, 201);
    });

    app.delete('/api/workspaces/:id/worktrees', async (c) => {
      const body = await parseJsonBody(c, deleteWorktreeSchema, { optional: true });
      const worktreeCwd = body.worktreeCwd ?? c.req.query('worktreeCwd');
      if (!worktreeCwd || worktreeCwd.trim() === '') {
        throw new HttpError(400, 'INVALID_BODY', "'worktreeCwd' is required");
      }
      const forceParam = c.req.query('force');
      const force = body.force ?? (forceParam === '1' || forceParam === 'true');
      const updated = await clientState.removeWorkspaceWorktree(c.req.param('id'), {
        worktreeCwd,
        force,
      });
      return c.json(updated, 200);
    });
  },
};
