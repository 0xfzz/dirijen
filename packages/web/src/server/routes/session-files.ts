/**
 * Session-scoped file browser, bounded preview reader, search, and streamed
 * range-capable download routes.
 */

import { throwFileFailure } from '../files/file-errors.ts';
import { listDirectory, openFileDownload, readText, searchPaths } from '../files/files.ts';
import { parseBoolQuery } from '../query.ts';
import type { WireModule } from '../router.ts';

export const sessionFileRoutes: WireModule = {
  name: 'session-files',
  register(app, { dirijen, logBuffer }) {
    const logCleanupError = (message: string, error: unknown): void => {
      logBuffer.push({
        level: 'warn',
        source: 'web',
        message,
        data: { error: error instanceof Error ? error.message : String(error) },
      });
    };
    app.get('/api/sessions/:id/files', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const path = c.req.query('path') ?? '';
      const hidden = parseBoolQuery(c.req.query('hidden'), 'hidden');
      const result = await listDirectory(session.cwd, path, hidden);
      if (!result.ok) {
        throwFileFailure(result);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/read', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const result = await readText(session.cwd, c.req.query('path') ?? '');
      if (!result.ok) {
        throwFileFailure(result);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/search', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const result = await searchPaths(session.cwd, c.req.query('q') ?? '');
      if (!result.ok) {
        throwFileFailure(result);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/download', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const rangeHeader = c.req.header('range');
      const result = await openFileDownload({
        root: session.cwd,
        path: c.req.query('path') ?? '',
        attachment: parseBoolQuery(c.req.query('download'), 'download'),
        ...(rangeHeader !== undefined ? { range: rangeHeader } : {}),
        onCleanupError: (error) => logCleanupError('file download handle cleanup failed', error),
      });
      if (!result.ok) {
        throwFileFailure(result);
      }
      const { download } = result;
      if (c.req.method === 'HEAD') {
        try {
          await download.stream.cancel();
        } catch (error) {
          logCleanupError('HEAD download stream cancel failed', error);
        }
        await download.close().catch(() => undefined);
        return new Response(null, { status: download.status, headers: download.headers });
      }
      const abortSignal = c.req.raw.signal;
      let cleaning: Promise<void> | undefined;
      const onAbort = (): void => {
        void cleanup('aborted');
      };
      const cleanup = (reason: string): Promise<void> => {
        if (cleaning !== undefined) return cleaning;
        cleaning = (async () => {
          abortSignal.removeEventListener('abort', onAbort);
          try {
            await download.stream.cancel();
          } catch (error) {
            logCleanupError(`download stream cancel failed (${reason})`, error);
          }
          await download.close().catch(() => undefined);
        })();
        return cleaning;
      };
      void download.done.then(
        () => {
          abortSignal.removeEventListener('abort', onAbort);
        },
        () => {
          abortSignal.removeEventListener('abort', onAbort);
        },
      );
      if (abortSignal.aborted) {
        onAbort();
      } else {
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        return new Response(download.stream, {
          status: download.status,
          headers: download.headers,
        });
      } catch (error) {
        await cleanup('response_error');
        throw error;
      }
    });
  },
};
