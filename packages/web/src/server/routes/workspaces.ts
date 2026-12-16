/**
 * Folderless workspace CRUD (name-only containers) and git-worktree management routes.
 */

import { resolve } from 'node:path';
import { MAX_WORKSPACE_PANE_SESSIONS } from '@dirijen/web-sdk';
import * as v from 'valibot';
import { createGitWorktree, inspectGitWorktrees, removeGitWorktree } from '../git/git-worktree.ts';
import { HttpError } from '../http.ts';
import { parseJsonBody, requireDirectory, type WireModule } from '../router.ts';
import { toWorkspacePaneSettings } from '../state/pane-service.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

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
  slots: v.optional(v.pipe(v.array(v.nullable(v.string())), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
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
  sessionIds: v.pipe(v.array(v.string()), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS)),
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
      const { body: createBody } = await runBeforeHook(
        hooks,
        'workspace.beforeCreate',
        { body: { name: body.name } },
        { status: 400, code: 'INVALID_BODY', reason: 'workspace creation rejected by plugin hook' },
      );
      const created = await clientState.createWorkspace({ name: createBody.name });
      const { workspace } = await runAfterHook(hooks, 'workspace.afterCreate', { workspace: created });
      return c.json(workspace, 201);
    });

    app.patch('/api/workspaces/:id', async (c) => {
      const body = await parseJsonBody(c, updateWorkspaceSchema);
      const id = c.req.param('id');
      const { body: patchBody } = await runBeforeHook(
        hooks,
        'workspace.beforeUpdate',
        {
          workspaceId: id,
          body: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.panes !== undefined
              ? {
                  panes: body.panes.map((p) => {
                    const settings = toWorkspacePaneSettings(p.settings);
                    return {
                      id: p.id,
                      name: p.name,
                      sessionIds: p.sessionIds,
                      createdAt: p.createdAt,
                      ...(settings !== undefined ? { settings } : {}),
                    };
                  }),
                }
              : {}),
          },
        },
        { status: 400, code: 'INVALID_BODY', reason: 'workspace update rejected by plugin hook' },
      );
      const updated = await clientState.updateWorkspace(id, patchBody);
      const { workspace } = await runAfterHook(hooks, 'workspace.afterUpdate', { workspace: updated });
      return c.json(workspace, 200);
    });

    app.delete('/api/workspaces/:id', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'workspace.beforeDelete',
        { workspaceId: id },
        { status: 409, code: 'INVALID_STATE', reason: 'workspace deletion blocked by plugin hook' },
      );
      const ws = clientState.getWorkspace(id);

      // Cascade delete all sessions dependent on this workspace so none are orphaned.
      const sessionIds = clientState.sessionIdsInWorkspace(ws.id);
      for (const sessionId of sessionIds) {
        await runBeforeHook(
          hooks,
          'session.beforeDelete',
          { sessionId },
          { status: 409, code: 'INVALID_STATE', reason: 'session deletion blocked by plugin hook' },
        );
        try {
          await dirijen.sessions.delete(sessionId);
        } catch {
          /* session already removed in core */
        }
        await clientState.onDeleted(sessionId);
        await runAfterHook(hooks, 'session.afterDelete', { sessionId });
      }

      await clientState.deleteWorkspace(ws.id);
      await runAfterHook(hooks, 'workspace.afterDelete', { workspaceId: ws.id });
      return c.body(null, 204);
    });

    app.post('/api/workspaces/:id/worktrees', async (c) => {
      const id = c.req.param('id');
      const ws = clientState.getWorkspace(id);
      const body = await parseJsonBody(c, createWorktreeSchema);

      const hooked = await runBeforeHook(
        hooks,
        'worktree.beforeCreate',
        {
          workspaceId: ws.id,
          ...(body.repoCwd !== undefined ? { repoCwd: body.repoCwd } : {}),
          branch: body.branch,
          ...(body.baseBranch !== undefined ? { baseBranch: body.baseBranch } : {}),
        },
        { status: 400, code: 'INVALID_BODY', reason: 'worktree creation rejected by plugin hook' },
      );

      let repoCwd = hooked.repoCwd?.trim() ? resolve(hooked.repoCwd.trim()) : undefined;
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
          if (inspected.length > 0 && repoCwd === undefined) {
            repoCwd = inspected[0]?.repoRoot ?? session.cwd;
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
        branch: hooked.branch,
        ...(hooked.baseBranch ? { baseBranch: hooked.baseBranch } : {}),
      });
      const subworkspace = {
        cwd: created.cwd,
        name: created.name,
        kind: 'worktree' as const,
        repoRoot: created.repoRoot,
        ...(created.branch ? { branch: created.branch } : {}),
        isMainWorktree: false,
      };
      const after = await runAfterHook(hooks, 'worktree.afterCreate', {
        workspace: ws,
        subworkspace,
      });
      return c.json(
        {
          workspace: after.workspace,
          subworkspace: after.subworkspace,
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
      const hooked = await runBeforeHook(
        hooks,
        'worktree.beforeDelete',
        { workspaceId: ws.id, worktreeCwd: resolve(worktreeCwd), force },
        { status: 409, code: 'INVALID_STATE', reason: 'worktree deletion blocked by plugin hook' },
      );
      await removeGitWorktree(hooked.worktreeCwd, hooked.force);
      await runAfterHook(hooks, 'worktree.afterDelete', {
        workspaceId: ws.id,
        worktreeCwd: hooked.worktreeCwd,
      });
      return c.json(ws, 200);
    });
  },
};
