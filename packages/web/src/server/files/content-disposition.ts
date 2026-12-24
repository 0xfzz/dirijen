/**
 * Shared Content-Disposition policy for session-file and prompt-attachment
 * responses.
 *
 * Both surfaces serve attacker/uploader-influenced content from the app's
 * origin, so they must agree on two things: names must never break the header
 * (no quotes, backslashes or control characters), and only media types that
 * cannot execute in-tab may be rendered `inline`. `x-content-type-options:
 * nosniff` stops sniffing, but it cannot stop a *correctly declared*
 * `text/html` / `image/svg+xml` from being treated as a document.
 */

/** Types that may execute markup/script when rendered at the origin. */
const ACTIVE_MEDIA_TYPES = new Set<string>(['text/html', 'application/xhtml+xml', 'image/svg+xml']);

/**
 * Whether a declared media type is safe to serve with `content-disposition:
 * inline`. Anything unknown, binary, or active is forced to download. `null`
 * means the caller had no reliable type, which is never safe to render.
 */
export function isInlineSafeMediaType(mediaType: string | null): boolean {
  if (mediaType === null) return false;
  const base = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (base === '' || ACTIVE_MEDIA_TYPES.has(base)) return false;
  // The "unknown binary" fallback must never be rendered as a document.
  if (base === 'application/octet-stream') return false;
  if (base.startsWith('image/') || base.startsWith('audio/') || base.startsWith('video/')) return true;
  if (base.startsWith('text/')) return true;
  return base === 'application/pdf' || base === 'application/json' || base === 'application/xml';
}

/** Sanitize a filename for a quoted, ByteString-safe `Content-Disposition` parameter. */
function sanitizeFilename(name: string): string {
  let out = '';
  let replacedRun = false;
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || ch === '"' || ch === '\\') continue;
    if (code > 0x7e) {
      if (!replacedRun) {
        out += '_';
        replacedRun = true;
      }
      continue;
    }
    out += ch;
    replacedRun = false;
  }
  return out.slice(0, 180);
}

export function contentDispositionFilename(name: string, fallback: string): string {
  return sanitizeFilename(name) || sanitizeFilename(fallback) || 'download';
}
