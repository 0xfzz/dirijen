/**
 * Harness-neutral IR text normalization: ANSI/control cleanup, injected
 * XML-noise stripping, pure-markup detection, Read-style line-prefix removal
 * and inline media replacement with stable synthetic placeholders.
 *
 * Every transform is idempotent and data-driven; nothing here names a harness.
 */
import { fnv1a32Hex, isRecord } from '@dirijen/protocol';
import { sanitizeText } from './tokenizer.ts';

const CLEAN_BLOCK_TAGS = new Set([
  'system-reminder',
  'system_reminder',
  'ide_opened_file',
  'ide_selection',
  'command-message',
  'task-notification',
  'environment_details',
  'background-result',
]);
const UNWRAP_TAGS = /<\/?(?:command-name|command-args)(?:\s[^<>]*)?>/gi;
const XML_ELEMENT = /<([A-Za-z][\w:-]*)(?:\s[^<>]*)?>([\s\S]*?)<\/\1\s*>\s*/g;
const STANDALONE_TAG = /<(\/?)([A-Za-z][\w:-]*)(?:\s[^<>]*)?\/?>/g;
const LINE_PREFIX = /^[ \t]*\d+(?:→|\t|\|[ \t]*|:[ \t]+| {2,})/;
const INLINE_IMAGE = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/=]*)/gi;
const LONG_BASE64 = /[A-Za-z0-9+/]{512,}={0,2}/g;

function tagIsNoise(tag: string): boolean {
  const name = tag.toLowerCase();
  return (
    CLEAN_BLOCK_TAGS.has(name) ||
    name.endsWith('-reminder') ||
    name.endsWith('_reminder') ||
    name.startsWith('local-command-')
  );
}

/** Remove injected XML-like noise blocks and unwrap command metadata tags. */
export function stripNoiseMarkup(text: string): string {
  if (text === '') return text;
  let current = text;
  for (;;) {
    let removed = false;
    current = current.replace(XML_ELEMENT, (match, tag: string) => {
      if (!tagIsNoise(tag)) return match;
      removed = true;
      return '';
    });
    if (!removed) break;
  }
  let unwrapped = false;
  current = current.replace(STANDALONE_TAG, (match, _slash: string, tag: string) => {
    if (!tagIsNoise(tag)) return match;
    unwrapped = true;
    return '';
  });
  current = current.replace(UNWRAP_TAGS, () => {
    unwrapped = true;
    return '';
  });
  return unwrapped ? current.replace(/\n{3,}/g, '\n\n') : current;
}

/** True when only markup/comments/whitespace remain. */
export function isPureMarkup(text: string): boolean {
  const cleaned = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[A-Za-z!][^<>]*>/g, '');
  return cleaned.trim() === '';
}

/** Remove leading numbered-line prefixes (`N→`, `N:`, `N|`, tab, or 2+ spaces). */
export function stripLineNumberPrefixes(text: string): string {
  if (text === '') return text;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] ?? '';
    for (;;) {
      const next = line.replace(LINE_PREFIX, '');
      if (next === line) break;
      line = next;
    }
    lines[index] = line;
  }
  return lines.join('\n');
}

function extensionOf(mediaType: string, kind: 'image' | 'document'): string {
  const slash = mediaType.indexOf('/');
  const candidate = slash < 0 ? '' : (mediaType.slice(slash + 1).split('+')[0] ?? '');
  const normalized = candidate === 'jpeg' ? 'jpg' : candidate;
  if (normalized !== '' && /^[a-z0-9]+$/.test(normalized)) return normalized;
  return kind === 'image' ? 'png' : 'bin';
}

/** Stable synthetic artifact placeholder for inline media bytes. */
export function mediaPlaceholder(kind: 'image' | 'document', mediaType?: string, data?: string): string {
  if (data === undefined || data === '') return kind === 'image' ? '[image]' : '[document]';
  const mime = mediaType ?? (kind === 'image' ? 'image/png' : 'application/octet-stream');
  return `[${kind}: artifact_${fnv1a32Hex(data)}.${extensionOf(mime, kind)}]`;
}

/** Replace inline data URLs and long base64 runs with stable placeholders. */
export function replaceInlineMedia(text: string): string {
  if (!text.includes('data:') && text.length < 512) return text;
  const withUrls = text.replace(INLINE_IMAGE, (match, mediaType: string, data: string) => {
    if (data === '') return match;
    const kind: 'image' | 'document' = mediaType.toLowerCase().startsWith('image/') ? 'image' : 'document';
    return mediaPlaceholder(kind, mediaType, data);
  });
  return withUrls.replace(LONG_BASE64, () => '[base64 omitted]');
}

function dataUrlParts(value: string): { mediaType?: string; data: string } | undefined {
  const match = /^data:([^;,]+)?;base64,([a-z0-9+/=]*)$/i.exec(value);
  if (!match) return undefined;
  return { ...(match[1] !== undefined ? { mediaType: match[1] } : {}), data: match[2] ?? '' };
}

function runtimeMimeOf(
  record: Record<string, unknown>,
  source: Record<string, unknown> | undefined,
): string | undefined {
  for (const key of ['mimeType', 'mediaType', 'media_type'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  if (source === undefined) return undefined;
  for (const key of ['media_type', 'mediaType'] as const) {
    const value = source[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

function runtimeUrlOf(record: Record<string, unknown>): string | undefined {
  const direct = record['url'] ?? record['image'];
  if (typeof direct === 'string') return direct;
  const nested = record['image_url'];
  if (typeof nested === 'string') return nested;
  if (isRecord(nested) && typeof nested['url'] === 'string') return nested['url'];
  return undefined;
}

function runtimeMediaShape(parts: {
  type: string;
  sourceType: string;
  mime: string | undefined;
  url: boolean;
  data: boolean;
}): boolean {
  return (
    parts.type === 'image' ||
    parts.type === 'image_url' ||
    parts.type === 'document' ||
    parts.sourceType === 'base64' ||
    (parts.mime?.startsWith('image/') ?? false) ||
    parts.url ||
    parts.data
  );
}

function runtimeMediaKind(type: string, mime: string | undefined): 'image' | 'document' {
  if (type === 'document') return 'document';
  if (mime !== undefined && !mime.startsWith('image/')) return 'document';
  return 'image';
}

function runtimeMediaData(
  sourceType: string,
  sourceData: string | undefined,
  urlParts: { data: string } | undefined,
  dataParts: { data: string } | undefined,
  dataField: string | undefined,
): string | undefined {
  if (sourceType === 'base64') return sourceData;
  if (urlParts !== undefined) return urlParts.data;
  if (dataParts !== undefined) return dataParts.data;
  return dataField;
}

function mediaRecordParts(
  record: Record<string, unknown>,
): { kind: 'image' | 'document'; mediaType?: string; data?: string } | undefined {
  const type = typeof record['type'] === 'string' ? record['type'].toLowerCase() : '';
  const source = isRecord(record['source']) ? record['source'] : undefined;
  const sourceType = typeof source?.['type'] === 'string' ? source['type'].toLowerCase() : '';
  const sourceData = typeof source?.['data'] === 'string' ? source['data'] : undefined;
  const mime = runtimeMimeOf(record, source);
  const candidateUrl = runtimeUrlOf(record);
  const dataField = typeof record['data'] === 'string' ? record['data'] : undefined;
  const urlParts = candidateUrl === undefined ? undefined : dataUrlParts(candidateUrl);
  const dataParts = dataField === undefined ? undefined : dataUrlParts(dataField);
  const shape = {
    type,
    sourceType,
    mime,
    url: urlParts !== undefined,
    data: dataParts !== undefined,
  };
  if (!runtimeMediaShape(shape)) return undefined;
  const kind = runtimeMediaKind(type, mime);
  const mediaType =
    urlParts?.mediaType ??
    dataParts?.mediaType ??
    mime ??
    (kind === 'image' ? 'image/png' : 'application/octet-stream');
  const data = runtimeMediaData(sourceType, sourceData, urlParts, dataParts, dataField);
  return { kind, mediaType, ...(data !== undefined ? { data } : {}) };
}

/** Replace structured media/base64 values with placeholder strings recursively. */
export function sanitizeMediaValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[truncated]';
  if (typeof value === 'string') return replaceInlineMedia(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMediaValue(item, depth + 1));
  }
  if (!isRecord(value)) return value;
  const media = mediaRecordParts(value);
  if (media !== undefined) return mediaPlaceholder(media.kind, media.mediaType, media.data);
  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    Object.defineProperty(sanitized, key, {
      value: sanitizeMediaValue(value[key], depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return sanitized;
}

/** Normalize IR text in one idempotent pass. */
export function normalizeIrText(text: string, toolOutput = false): string {
  let out = sanitizeText(text);
  out = stripNoiseMarkup(out);
  out = replaceInlineMedia(out);
  if (toolOutput) out = stripLineNumberPrefixes(out);
  return out;
}
