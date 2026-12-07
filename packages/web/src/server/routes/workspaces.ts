/**
 * Folderless workspace CRUD (name-only containers) and git-worktree management routes.
 */

import { resolve } from 'node:path';
import * as v from 'valibot';
import { createGitWorktree, inspectGitWorktrees, removeGitWorktree } from '../git/git-worktree.ts';
import { HttpError } from '../http.ts';
import { parseJsonBody, requireDirectory, type WireModule } from '../router.ts';

const createWorkspaceSchema = v.object({
  name: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
});

/** @deprecated Legacy workspace-nested pane schema preserved only for older clients; prefer `/api/panes`. */
const workspacePaneSettingsSchema = v.object({
  template: v.optional(
    v.pipe(
      v.string(),
      v.transform((val) => val.trim()),
      v.minLength(1),
    ),
  ),
  slots: v.optional(v.pipe(v.array(v.nullable(v.string())), v.maxLength(4))),
  sizes: v.optional(v.record(v.string(), v.number())),
  maximizedSessionId: v.optional(v.string()),
});

const workspacePaneSchema = v.object({
  id: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
  name: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
  sessionIds: v.pipe(v.array(v.string()), v.maxLength(4)),
  createdAt: v.number(),
  settings: v.optional(workspacePaneSettingsSchema),
});

const updateWorkspaceSchema = v.object({
  name: v.optional(
    v.pipe(
      v.string(),
      v.transform((val) => val.trim()),
      v.minLength(1),
    ),
  ),
  panes: v.optional(v.array(workspacePaneSchema)),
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
  register(app, { dirijen, clientState, hooks }) {
    app.get('/api/workspaces', (c) => c.json(clientState.listWorkspaces()));

    app.get('/api/workspaces/:id', (c) => c.json(clientState.getWorkspace(c.req.param('id'))));

    app.post('/api/workspaces', async (c) => {
      const body = await parseJsonBody(c, createWorkspaceSchema);
      const created = await clientState.createWorkspace({ name: body.name });
      return c.json(created, 201);
    });

    app.patch('/api/workspaces/:id', async (c) => {
      const body = await parseJsonBody(c, updateWorkspaceSchema);
      const updated = await clientState.updateWorkspace(c.req.param('id'), {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.panes !== undefined ? { panes: body.panes } : {}),
      });
      return c.json(updated, 200);
    });

    app.delete('/api/workspaces/:id', async (c) => {
      const id = c.req.param('id');
      if (hooks !== undefined) {
        const hooked = (await hooks.run('workspace.beforeDelete', { workspaceId: id })) as {
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(
            409,
            'INVALID_STATE',
            hooked.reason ?? 'workspace deletion blocked by plugin hook',
          );
        }
      }
      const ws = clientState.getWorkspace(id);

      // Cascade delete all sessions dependent on this workspace so none are orphaned.
      const sessionIds = clientState.sessionIdsInWorkspace(ws.id);
      for (const sessionId of sessionIds) {
        try {
          await dirijen.sessions.delete(sessionId);
        } catch {
          /* session already removed in core */
        }
        await clientState.onDeleted(sessionId);
      }

      await clientState.deleteWorkspace(ws.id);
      return c.body(null, 204);
    });

    app.post('/api/workspaces/:id/worktrees', async (c) => {
      const id = c.req.param('id');
      const ws = clientState.getWorkspace(id);
      const body = await parseJsonBody(c, createWorktreeSchema);

      let repoCwd = body.repoCwd?.trim() ? resolve(body.repoCwd.trim()) : undefined;
      if (repoCwd !== undefined) {
        await requireDirectory(repoCwd);
      } else {
        const wsSessionIds = new Set(clientState.sessionIdsInWorkspace(ws.id));
        const allSessions = await dirijen.sessions.list();
        const wsSessions = allSessions
          .filter((s) => wsSessionIds.has(s.id))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        for (const session of wsSessions) {
          const inspected = await inspectGitWorktrees(session.cwd);
          if (inspected.length > 0) {
            repoCwd = inspected[0]?.repoRoot ?? session.cwd;
            break;
          }
        }
      }

      if (!repoCwd) {
        throw new HttpError(
          400,
          'INVALID_BODY',
          "'repoCwd' is required when the workspace has no git-repository sessions",
        );
      }

      const created = await createGitWorktree(repoCwd, {
        branch: body.branch,
        ...(body.baseBranch ? { baseBranch: body.baseBranch } : {}),
      });
      return c.json(
        {
          workspace: ws,
          subworkspace: {
            cwd: created.cwd,
            name: created.name,
            kind: 'worktree' as const,
            repoRoot: created.repoRoot,
            ...(created.branch ? { branch: created.branch } : {}),
            isMainWorktree: false,
          },
        },
        201,
      );
    });

    app.delete('/api/workspaces/:id/worktrees', async (c) => {
      const id = c.req.param('id');
      const ws = clientState.getWorkspace(id);
      const body = await parseJsonBody(c, deleteWorktreeSchema, { optional: true });
      const worktreeCwd = body.worktreeCwd ?? c.req.query('worktreeCwd');
      if (!worktreeCwd || worktreeCwd.trim() === '') {
        throw new HttpError(400, 'INVALID_BODY', "'worktreeCwd' is required");
      }
      const forceParam = c.req.query('force');
      const force = body.force ?? (forceParam === '1' || forceParam === 'true');
      await removeGitWorktree(resolve(worktreeCwd), force);
      return c.json(ws, 200);
    });
  },
};
