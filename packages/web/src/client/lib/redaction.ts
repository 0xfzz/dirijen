/**
 * Redaction for untrusted transcript/tool payloads before rendering or caching.
 *
 * Inline data URLs and long base64 blobs are replaced with explicit markers so
 * they never enter the DOM or offline cache; embedded image data URLs inside
 * larger strings are redacted too.
 */
import { isRecord } from '@dirijen/web-sdk';

export const INLINE_MEDIA_OMITTED = '[inline media omitted]';
export const BASE64_OMITTED = '[base64 omitted]';

const DATA_URL_PREFIX_RE = /^data:([^;,]+)?(?:;base64)?,/i;
const EMBEDDED_DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]{16,}/gi;
const LONG_BASE64_RE = /^[A-Za-z0-9+/=\r\n]{512,}$/;

/** Redact inline media/base64 blobs from one string. */
export function redactInlineMediaText(value: string): string {
  if (DATA_URL_PREFIX_RE.test(value)) return INLINE_MEDIA_OMITTED;
  if (value.length >= 512 && LONG_BASE64_RE.test(value)) return BASE64_OMITTED;
  if (value.includes('data:image/')) {
    return value.replace(EMBEDDED_DATA_URL_RE, INLINE_MEDIA_OMITTED);
  }
  return value;
}

/** Recursively substitute inline media/base64 strings with their redaction markers. */
export function stringifySafe(value: unknown, depth = 0): unknown {
  if (depth > 10) return '[truncated]';
  if (typeof value === 'string') return redactInlineMediaText(value);
  if (Array.isArray(value)) return value.map((item) => stringifySafe(item, depth + 1));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = stringifySafe(item, depth + 1);
  }
  return out;
}
