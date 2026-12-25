/**
 * Runtime tool-media reads. Bytes are content-addressed, already transcoded to
 * a safe raster type and served immutable; the route is auth-protected by the
 * shared `/api/*` middleware.
 */
import { contentDispositionFilename } from '../files/content-disposition.ts';
import { HttpError } from '../http.ts';
import { binaryResponseHeaders } from '../http-response.ts';
import type { WireModule } from '../router.ts';

export const mediaRoutes: WireModule = {
  name: 'media',
  register(app, { clientState }) {
    app.get('/api/media/:id', async (c) => {
      const store = clientState.media;
      if (store === undefined) throw new HttpError(404, 'NOT_FOUND', 'media is unavailable');
      const id = c.req.param('id');
      const file = await store.read(id);
      if (file === undefined) throw new HttpError(404, 'NOT_FOUND', `unknown media '${id}'`);
      const fallback = `${file.info.mediaId.slice(0, 12)}.webp`;
      const filename = contentDispositionFilename(file.info.name ?? fallback, fallback);
      const headers = binaryResponseHeaders({
        contentType: file.info.mediaType,
        contentLength: file.bytes.byteLength,
        disposition: { type: 'inline', filename },
        cacheControl: 'private, max-age=31536000, immutable',
        contentSecurityPolicy: "default-src 'none'; sandbox",
      });
      return new Response(new Uint8Array(file.bytes), { status: 200, headers });
    });
  },
};
