/**
 * Health, server info, and workspace filesystem browsing routes.
 */

import * as v from 'valibot';
import { createDirectory, listDirectoryFolders, listWorkspaceFiles } from '../files/workspace-fs.ts';
import { HttpError } from '../http.ts';
import { parseOptionalBoolQuery } from '../query.ts';
import { parseJsonBody, parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import { buildServerInfo } from './server-info.ts';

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
  includeDirs: v.optional(v.string()),
});

export const systemRoutes: WireModule = {
  name: 'system',
  register(
    app,
    { dirijen, logBuffer, version, startedAt, cwd, hooks, harnesses, defaultAttentionTimeoutMs },
  ) {
    app.get('/api/health', (c) =>
      c.json({
        ok: true,
        version,
        startedAt,
        uptimeMs: Date.now() - startedAt,
      }),
    );

    app.get('/api/info', async (c) =>
      // One call gives a client everything it needs to render a harness: label,
      // capabilities, and the brand marks the adapter package itself ships.
      c.json(
        buildServerInfo(await dirijen.adapters.list(), {
          version,
          startedAt,
          cwd,
          defaultAttentionTimeoutMs,
          harnesses,
        }),
      ),
    );

    app.get('/api/fs/dirs', async (c) => {
      const q = parseQuery(c, fsDirsQuerySchema);
      return c.json(await listDirectoryFolders(q.path, cwd));
    });

    app.post('/api/fs/dirs', async (c) => {
      const body = await parseJsonBody(c, fsMkdirBodySchema);
      const hooked = await runBeforeHook(
        hooks,
        'fs.beforeCreateDir',
        { parent: body.parent, name: body.name },
        { status: 400, code: 'INVALID_BODY', reason: 'directory creation rejected by plugin hook' },
      );
      const created = await createDirectory(hooked.parent, hooked.name, cwd);
      const after = await runAfterHook(hooks, 'fs.afterCreateDir', { directory: created });
      return c.json(after.directory, 201);
    });

    app.get('/api/fs/files', async (c) => {
      const q = parseQuery(c, fsFilesQuerySchema);
      const limit = parseOptionalIntQuery(q.limit, 'limit');
      const includeDirs = parseOptionalBoolQuery(q.includeDirs, 'includeDirs');
      const targetCwd = q.cwd?.trim();
      if (!targetCwd) {
        throw new HttpError(400, 'INVALID_QUERY', "'cwd' is required");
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
          ...(includeDirs !== undefined ? { includeDirs } : {}),
        }),
      );
    });
  },
};
