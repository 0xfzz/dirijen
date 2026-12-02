/**
 * Health, server info, and workspace filesystem browsing routes.
 */

import { CONTRACT_VERSION } from '@dirijen/core';
import * as v from 'valibot';
import { decorateAdapterInfo } from '../client-state.ts';
import { listDirectoryFolders, listWorkspaceFiles } from '../git-worktree.ts';
import { HttpError } from '../http.ts';
import { parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';

const fsDirsQuerySchema = v.object({
  path: v.optional(v.string()),
});

const fsFilesQuerySchema = v.object({
  cwd: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  q: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const systemRoutes: WireModule = {
  name: 'system',
  register(app, { dirijen, clientState, logBuffer, version, startedAt, cwd }) {
    app.get('/api/health', (c) =>
      c.json({
        ok: true,
        version,
        uptimeMs: Date.now() - startedAt,
      }),
    );

    app.get('/api/info', async (c) => {
      const adapters = (await dirijen.adapters.list()).map((info) => decorateAdapterInfo(info));
      return c.json({
        name: '@dirijen/web',
        version,
        contractVersion: CONTRACT_VERSION,
        cwd,
        adapters,
      });
    });

    app.get('/api/fs/dirs', async (c) => {
      const q = parseQuery(c, fsDirsQuerySchema);
      return c.json(await listDirectoryFolders(q.path, cwd));
    });

    app.get('/api/fs/files', async (c) => {
      const q = parseQuery(c, fsFilesQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const ws = q.workspaceId !== undefined ? clientState.getWorkspace(q.workspaceId) : undefined;
      const targetCwd = q.cwd?.trim() || ws?.cwd;
      if (!targetCwd) {
        throw new HttpError(400, 'INVALID_BODY', "either 'cwd' or 'workspaceId' is required");
      }
      const extraRoots = ws?.folders.filter((folder) => folder !== targetCwd);
      logBuffer.push({
        level: 'debug',
        source: 'web',
        message: 'fs.files lookup',
        data: { cwd: targetCwd, q: q.q ?? '' },
      });
      return c.json(
        await listWorkspaceFiles({
          cwd: targetCwd,
          ...(extraRoots && extraRoots.length > 0 ? { extraRoots } : {}),
          ...(q.q !== undefined ? { query: q.q } : {}),
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
    });
  },
};
