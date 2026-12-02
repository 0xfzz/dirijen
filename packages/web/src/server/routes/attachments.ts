/**
 * Prompt attachment upload, preview download, and draft cleanup routes.
 */

import { MAX_ATTACHMENT_BYTES } from '../attachments.ts';
import { readBoundedRequestBytes, type WireModule } from '../router.ts';

function safeContentDispositionName(name: string): string {
  return name.replace(/["\\\r\n\0]/g, '_').slice(0, 120) || 'attachment';
}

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
      const headers: Record<string, string> = {
        'content-type': record.mediaType,
        'content-length': String(bytes.byteLength),
        'content-disposition': `inline; filename="${safeContentDispositionName(record.name)}"`,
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
