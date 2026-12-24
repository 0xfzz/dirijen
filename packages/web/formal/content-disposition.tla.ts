/**
 * DIRECT — exercises `packages/web/src/server/files/content-disposition.ts`
 * (`isInlineSafeMediaType`, `contentDispositionFilename`).
 *
 * State: `media` (17 declared media-type presets), `inlineSafe`, `nameCase`
 * (7 filename presets), `cleanName`.
 * Actions: `checkMedia`, `checkName`.
 * Bounds: fixed literal media types and filenames; filename length cap 180.
 * Properties: active markup types (`text/html`, XHTML, SVG), missing/empty
 * types, whitespace/parameter-only types, and `application/octet-stream` are
 * never inline-safe; image/audio/video/text/pdf/json/xml are inline-safe
 * including parameterized/uppercase forms; sanitized filenames contain no
 * quote, backslash, control, or DEL characters, are non-empty, and truncate at
 * 180 characters; a name that sanitizes to empty falls back to the caller's
 * fallback.
 * Exclusions: HTTP header assembly, multipart/attachment route handling,
 * percent-encoding/RFC 5987 filename* variants.
 */
import {
  contentDispositionFilename,
  isInlineSafeMediaType,
} from '../src/server/files/content-disposition.ts';

type Media =
  | 'html'
  | 'html_upper'
  | 'html_param'
  | 'xhtml'
  | 'svg'
  | 'octet'
  | 'null'
  | 'empty'
  | 'spaces'
  | 'png'
  | 'png_upper_param'
  | 'audio'
  | 'video'
  | 'text'
  | 'pdf'
  | 'json'
  | 'xml'
  | 'unknown';

type NameCase =
  | 'clean'
  | 'quotes'
  | 'backslash'
  | 'controls'
  | 'long'
  | 'dangerous_only'
  | 'path'
  | 'unicode';

let media: Media = 'null';
let inlineSafe = false;
let nameMatchesContract = true;
let nameHeaderSafe = true;

const mediaValue = (kind: Media): string | null => {
  if (kind === 'html') return 'text/html';
  if (kind === 'html_upper') return 'TEXT/HTML';
  if (kind === 'html_param') return 'text/html; charset=utf-8';
  if (kind === 'xhtml') return 'application/xhtml+xml';
  if (kind === 'svg') return 'image/svg+xml';
  if (kind === 'octet') return 'application/octet-stream';
  if (kind === 'null') return null;
  if (kind === 'empty') return '';
  if (kind === 'spaces') return '   ; charset=utf-8';
  if (kind === 'png') return 'image/png';
  if (kind === 'png_upper_param') return ' IMAGE/PNG ; charset=binary';
  if (kind === 'audio') return 'audio/mpeg';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'text') return 'text/plain; charset=utf-8';
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'json') return 'application/json';
  if (kind === 'xml') return 'application/xml';
  return 'application/x-custom';
};

const expectedInline = (kind: Media): boolean =>
  kind === 'png' ||
  kind === 'png_upper_param' ||
  kind === 'audio' ||
  kind === 'video' ||
  kind === 'text' ||
  kind === 'pdf' ||
  kind === 'json' ||
  kind === 'xml';

const rawName = (kind: NameCase): string => {
  if (kind === 'clean') return 'report.pdf';
  if (kind === 'quotes') return 'a"b.txt';
  if (kind === 'backslash') return 'a\\b.txt';
  if (kind === 'controls') return 'a\nb\tc\r.pdf';
  if (kind === 'long') return 'x'.repeat(220);
  if (kind === 'dangerous_only') return '"\n\\';
  if (kind === 'unicode') return `${String.fromCharCode(0x6587, 0x6863)}.txt`;
  return 'dir/file.txt';
};

const fallbackName = (kind: NameCase): string =>
  kind === 'dangerous_only' ? 'download.bin' : 'fallback.bin';

const expectedClean = (kind: NameCase): string => {
  if (kind === 'clean') return 'report.pdf';
  if (kind === 'quotes') return 'ab.txt';
  if (kind === 'backslash') return 'ab.txt';
  if (kind === 'controls') return 'abc.pdf';
  if (kind === 'long') return 'x'.repeat(180);
  if (kind === 'dangerous_only') return 'download.bin';
  if (kind === 'unicode') return '_.txt';
  return 'dir/file.txt';
};

export const checkMedia = (kind: Media) => {
  media = kind;
  inlineSafe = isInlineSafeMediaType(mediaValue(kind));
};

const headerSafe = (name: string): boolean => {
  if (name.length === 0 || name.length > 180) return false;
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code > 0x7e || ch === '"' || ch === '\\') return false;
  }
  return true;
};

export const checkName = (kind: NameCase) => {
  const cleaned = contentDispositionFilename(rawName(kind), fallbackName(kind));
  nameHeaderSafe = headerSafe(cleaned);
  nameMatchesContract = cleaned === expectedClean(kind);
};

export const inlineSafeMatchesContract = () => inlineSafe === expectedInline(media);

export const activeOrUnknownNeverInline = () => {
  if (media === 'html' || media === 'html_upper' || media === 'html_param') return !inlineSafe;
  if (media === 'xhtml' || media === 'svg' || media === 'octet') return !inlineSafe;
  if (media === 'null' || media === 'empty' || media === 'spaces' || media === 'unknown') return !inlineSafe;
  return true;
};

export const safeMediaTypesAreInline = () => {
  if (
    media === 'png' ||
    media === 'png_upper_param' ||
    media === 'audio' ||
    media === 'video' ||
    media === 'text' ||
    media === 'pdf' ||
    media === 'json' ||
    media === 'xml'
  ) {
    return inlineSafe;
  }
  return true;
};

export const filenameIsHeaderSafe = () => nameHeaderSafe;

export const filenameMatchesContract = () => nameMatchesContract;
