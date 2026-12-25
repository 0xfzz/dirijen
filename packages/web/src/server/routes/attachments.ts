/**
 * Prompt attachment upload, preview download, and draft cleanup routes.
 */

import { MAX_ATTACHMENT_BYTES } from '../files/attachments.ts';
import { contentDispositionFilename, isInlineSafeMediaType } from '../files/content-disposition.ts';
import { HttpError } from '../http.ts';
import { binaryResponseHeaders } from '../http-response.ts';
import { readBoundedRequestBytes, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

export const attachmentRoutes: WireModule = {
  name: 'attachments',
  register(app, { clientState, hooks, dirijen }) {
    app.post('/api/attachments', async (c) => {
      const data = await readBoundedRequestBytes(c.req.raw, MAX_ATTACHMENT_BYTES);
      const name = c.req.query('name');
      const sessionId = c.req.query('sessionId');
      const session = sessionId ? await dirijen.sessions.get(sessionId).catch(() => null) : null;
      if (sessionId !== undefined && sessionId.trim() !== '' && session === null) {
        throw new HttpError(404, 'NOT_FOUND', `unknown session '${sessionId}'`);
      }
      const mediaType = c.req.header('content-type') ?? undefined;
      const before = await runBeforeHook(
        hooks,
        'attachment.beforeUpload',
        {
          size: data.byteLength,
          ...(name !== undefined ? { name } : {}),
          ...(mediaType !== undefined ? { mediaType } : {}),
        },
        { status: 400, code: 'INVALID_BODY', reason: 'attachment upload rejected by plugin hook' },
      );
      const uploaded = await clientState.attachments.stage({
        data,
        ...(before.name !== undefined ? { name: before.name } : {}),
        ...(before.mediaType !== undefined ? { mediaType: before.mediaType } : {}),
        ...(session?.cwd ? { cwd: session.cwd } : {}),
      });
      const after = await runAfterHook(hooks, 'attachment.afterUpload', { attachment: uploaded });
      return c.json(after.attachment, 201);
    });

    app.get('/api/attachments/:id', async (c) => {
      const { record, bytes } = await clientState.attachments.read(c.req.param('id'));
      // `record.mediaType` is the uploader's declared `content-type`; only a
      // safe allow-list may render inline, everything else downloads so an
      // upload labelled `text/html` cannot run at the app's origin.
      const disposition = isInlineSafeMediaType(record.mediaType) ? 'inline' : 'attachment';
      const headers = binaryResponseHeaders({
        contentType: record.mediaType,
        contentLength: bytes.byteLength,
        disposition: {
          type: disposition,
          filename: contentDispositionFilename(record.name, 'attachment'),
        },
        cacheControl: 'private, max-age=31536000, immutable',
      });
      return new Response(new Uint8Array(bytes), { status: 200, headers });
    });

    app.delete('/api/attachments/:id', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'attachment.beforeDelete',
        { attachmentId: id },
        { status: 409, code: 'INVALID_STATE', reason: 'attachment deletion blocked by plugin hook' },
      );
      const removed = !clientState.isAttachmentReferenced(id);
      if (removed) {
        await clientState.attachments.remove(id);
      }
      await runAfterHook(hooks, 'attachment.afterDelete', { attachmentId: id, removed });
      return c.body(null, 204);
    });
  },
};
