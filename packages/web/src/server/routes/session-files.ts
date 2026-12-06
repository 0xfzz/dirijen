/**
 * Session-scoped file browser, bounded preview reader, search, and streamed
 * range-capable download routes.
 */

import { Readable } from 'node:stream';
import { listDirectory, openFileDownload, readText, searchPaths, statusForFileCode } from '../files/files.ts';
import { HttpError } from '../http.ts';
import type { WireModule } from '../router.ts';

export const sessionFileRoutes: WireModule = {
  name: 'session-files',
  register(app, { dirijen }) {
    app.get('/api/sessions/:id/files', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const path = c.req.query('path') ?? '';
      const hidden = c.req.query('hidden') === '1' || c.req.query('hidden') === 'true';
      const result = await listDirectory(session.cwd, path, hidden);
      if (!result.ok) {
        throw new HttpError(statusForFileCode(result.code), result.code.toUpperCase(), result.message);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/read', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const result = await readText(session.cwd, c.req.query('path') ?? '');
      if (!result.ok) {
        throw new HttpError(statusForFileCode(result.code), result.code.toUpperCase(), result.message);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/search', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const result = await searchPaths(session.cwd, c.req.query('q') ?? '');
      if (!result.ok) {
        throw new HttpError(statusForFileCode(result.code), result.code.toUpperCase(), result.message);
      }
      return c.json(result, 200);
    });

    app.get('/api/sessions/:id/files/download', async (c) => {
      const session = await dirijen.sessions.get(c.req.param('id'));
      const rangeHeader = c.req.header('range');
      const result = await openFileDownload({
        root: session.cwd,
        path: c.req.query('path') ?? '',
        attachment: c.req.query('download') === '1',
        ...(rangeHeader !== undefined ? { range: rangeHeader } : {}),
      });
      if (!result.ok) {
        throw new HttpError(statusForFileCode(result.code), result.code.toUpperCase(), result.message);
      }
      const { download } = result;
      if (c.req.method === 'HEAD') {
        download.stream.destroy();
        await download.close();
        return new Response(null, { status: download.status, headers: download.headers });
      }
      c.req.raw.signal.addEventListener(
        'abort',
        () => {
          download.stream.destroy();
          void download.close().catch(() => {});
        },
        { once: true },
      );
      return new Response(Readable.toWeb(download.stream) as ReadableStream<Uint8Array>, {
        status: download.status,
        headers: download.headers,
      });
    });
  },
};
