/**
 * Health, server info, and workspace filesystem browsing routes.
 */

import { CONTRACT_VERSION } from '@dirijen/core';
import * as v from 'valibot';
import { decorateAdapterInfo } from '../client-state.ts';
import { createDirectory, listDirectoryFolders, listWorkspaceFiles } from '../files/workspace-fs.ts';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';

const fsDirsQuerySchema = v.object({
  path: v.optional(v.string()),
});

const fsMkdirBodySchema = v.object({
  parent: v.optional(v.string()),
  name: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
});

const fsFilesQuerySchema = v.object({
  cwd: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  q: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const systemRoutes: WireModule = {
  name: 'system',
  register(app, { dirijen, logBuffer, version, startedAt, cwd }) {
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

    app.post('/api/fs/dirs', async (c) => {
      const body = await parseJsonBody(c, fsMkdirBodySchema);
      return c.json(await createDirectory(body.parent, body.name, cwd), 201);
    });

    app.get('/api/fs/files', async (c) => {
      const q = parseQuery(c, fsFilesQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const targetCwd = q.cwd?.trim();
      if (!targetCwd) {
        throw new HttpError(400, 'INVALID_BODY', "'cwd' is required");
      }
      logBuffer.push({
        level: 'debug',
        source: 'web',
        message: 'fs.files lookup',
        data: { cwd: targetCwd, q: q.q ?? '' },
      });
      return c.json(
        await listWorkspaceFiles({
          cwd: targetCwd,
          ...(q.q !== undefined ? { query: q.q } : {}),
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
    });
  },
};
