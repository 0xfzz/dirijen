/**
 * Static assets for the chat UI.
 *
 * `public/` only, `GET`/`HEAD` only, and the resolved path must stay inside the
 * root. The containment check is a guard, not a convention: the browser chooses
 * the URL, so a `..` segment must be impossible to smuggle through decoding.
 */
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve } from 'node:path';
import { isPathInside } from './files/fs-safety.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * @param root absolute path of the directory to serve
 * @returns a `serve` that answers `true` when it handled the request
 */
export function createStatic(root: string) {
  const base = resolve(root);

  return async function serve(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return false;
    }
    // A NUL byte is never a legitimate asset path.
    if (decoded.includes('\0')) return false;

    const target = resolve(base, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
    if (!isPathInside(base, target)) return false;

    let filePath = target;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) filePath = resolve(filePath, 'index.html');
    } catch {
      return false;
    }

    let data: Buffer;
    try {
      data = await readFile(filePath);
    } catch {
      return false;
    }

    res.writeHead(200, {
      ...SECURITY_RESPONSE_HEADERS,
      'content-type': TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': data.length,
      // The UI is a dev surface: always revalidate, never cache a stale bundle.
      // (Build-versioned `?v=` URLs change the service-worker cache key even
      // though this header stays the same.)
      'cache-control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
    return true;
  };
}
