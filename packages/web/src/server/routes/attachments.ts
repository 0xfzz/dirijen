/**
 * Prompt attachment upload, preview download, and draft cleanup routes.
 */

import { MAX_ATTACHMENT_BYTES } from '../files/attachments.ts';
import { contentDispositionFilename, isInlineSafeMediaType } from '../files/content-disposition.ts';
import { readBoundedRequestBytes, type WireModule } from '../router.ts';

export const attachmentRoutes: WireModule = {
  name: 'attachments',
  register(app, { clientState }) {
    app.post('/api/attachments', async (c) => {
      const data = await readBoundedRequestBytes(c.req.raw, MAX_ATTACHMENT_BYTES);
      const name = c.req.query('name');
      const mediaType = c.req.header('content-type') ?? undefined;
      const uploaded = await clientState.attachments.stage({
        data,
        ...(name !== undefined ? { name } : {}),
        ...(mediaType !== undefined ? { mediaType } : {}),
      });
      return c.json(uploaded, 201);
    });

    app.get('/api/attachments/:id', async (c) => {
      const { record, bytes } = await clientState.attachments.read(c.req.param('id'));
      // `record.mediaType` is the uploader's declared `content-type`; only a
      // safe allow-list may render inline, everything else downloads so an
      // upload labelled `text/html` cannot run at the app's origin.
      const disposition = isInlineSafeMediaType(record.mediaType) ? 'inline' : 'attachment';
      const headers: Record<string, string> = {
        'content-type': record.mediaType,
        'content-length': String(bytes.byteLength),
        'content-disposition': `${disposition}; filename="${contentDispositionFilename(record.name, 'attachment')}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=31536000, immutable',
      };
      return new Response(new Uint8Array(bytes), { status: 200, headers });
    });

    app.delete('/api/attachments/:id', async (c) => {
      const id = c.req.param('id');
      if (!clientState.isAttachmentReferenced(id)) {
        await clientState.attachments.remove(id);
      }
      return c.body(null, 204);
    });
  },
};
