/**
 * Static assets for the chat UI.
 *
 * `public/` only, `GET`/`HEAD` only, and the resolved path must stay inside the
 * root. The containment check is a guard, not a convention: the browser chooses
 * the URL, so a `..` segment must be impossible to smuggle through decoding.
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assetMimeTypeFor } from '@dirijen/web-sdk';
import { isPathInside } from './files/fs-safety.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';

/**
 * Web-Standard static asset handler for `public/`.
 *
 * @param root absolute path of the directory to serve
 * @returns a handler returning `Response` when matched, or `null` otherwise
 */
export function createStaticFetch(root: string) {
  const base = resolve(root);

  return async function serve(req: Request, pathname: string): Promise<Response | null> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return null;

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    // A NUL byte is never a legitimate asset path.
    if (decoded.includes('\0')) return null;

    const target = resolve(base, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
    if (!isPathInside(base, target)) return null;

    let filePath = target;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) filePath = resolve(filePath, 'index.html');
    } catch {
      return null;
    }

    let data: Uint8Array;
    try {
      data = await readFile(filePath);
    } catch {
      return null;
    }

    return new Response(req.method === 'HEAD' ? null : new Uint8Array(data), {
      status: 200,
      headers: {
        ...SECURITY_RESPONSE_HEADERS,
        'content-type': assetMimeTypeFor(filePath),
        'content-length': String(data.byteLength),
        // The UI is a dev surface: always revalidate, never cache a stale bundle.
        // (Build-versioned `?v=` URLs change the service-worker cache key even
        // though this header stays the same.)
        'cache-control': 'no-cache',
      },
    });
  };
}
