/**
 * Generic tool content extraction: plain text, vendor/ACP content block lists,
 * structured diffs, inline image blocks, and redacted JSON fallback.
 *
 * All extracted images become transient `ToolMediaInput` values; raw payloads
 * passed through `redactInlineBinary` never retain data URLs or long base64
 * blobs. Harness adapters only call these helpers — no harness vocabulary here.
 */
import type { ToolContentInput, ToolMediaInput } from '@dirijen/protocol/adapter';
import { isRecord, num, str } from '../data/get.ts';
import { toolFileChangesFromResult } from './changes.ts';
import { changeFromUnifiedDiff } from './diff-lines.ts';

const DATA_URL_RE = /^data:([^;,]+)?(?:;base64)?,(.*)$/s;
const LONG_BASE64_RE = /^[A-Za-z0-9+/=\r\n]{512,}$/;

function mediaFromDataUrl(value: string): ToolMediaInput | undefined {
  const match = DATA_URL_RE.exec(value.trim());
  if (!match) return undefined;
  const mediaType = match[1] ?? 'application/octet-stream';
  if (!mediaType.startsWith('image/')) return undefined;
  const data = match[2] ?? '';
  if (data === '') return undefined;
  return { mediaType, data };
}

function mediaFromBlock(record: Record<string, unknown>): ToolMediaInput | undefined {
  const type = str(record['type']);
  const source = record['source'];
  if (type === 'image' || type === 'image_url') {
    const sourceRec = isRecord(source) ? source : undefined;
    if (sourceRec?.['type'] === 'base64' && typeof sourceRec['data'] === 'string') {
      const mediaType = str(sourceRec['media_type']) ?? str(sourceRec['mediaType']) ?? 'image/png';
      return sourceRec['data'] === '' ? undefined : { mediaType, data: sourceRec['data'] };
    }
    if (typeof source === 'string') {
      const fromUrl = mediaFromDataUrl(source);
      if (fromUrl) return fromUrl;
    }
    if (typeof record['data'] === 'string' && record['data'] !== '') {
      const mediaType =
        str(record['mimeType']) ?? str(record['mediaType']) ?? str(record['media_type']) ?? 'image/png';
      return { mediaType, data: record['data'] };
    }
    const imageUrl = isRecord(record['image_url']) ? record['image_url'] : undefined;
    if (typeof imageUrl?.['url'] === 'string') {
      const fromUrl = mediaFromDataUrl(imageUrl['url']);
      if (fromUrl) return fromUrl;
    }
  }
  if (typeof record['data'] === 'string' && record['data'].startsWith('data:image/')) {
    return mediaFromDataUrl(record['data']);
  }
  return undefined;
}

function diffContent(record: Record<string, unknown>): ToolContentInput[] {
  const path = str(record['path']) ?? str(record['file']) ?? str(record['filePath']) ?? 'file';
  const changes = toolFileChangesFromResult(record);
  if (changes.length > 0) return changes.map((change) => ({ type: 'diff', change }));
  const unified = str(record['unified']) ?? str(record['diff']);
  if (unified) {
    return [{ type: 'diff', change: changeFromUnifiedDiff(path, unified) }];
  }
  return [];
}

function contentFromValue(value: unknown, depth: number): ToolContentInput[] {
  if (depth > 6 || value === undefined || value === null) return [];
  if (typeof value === 'string') {
    return value === '' ? [] : [{ type: 'text', text: value }];
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return [{ type: 'text', text: String(value) }];
  }
  if (Array.isArray(value)) {
    const out: ToolContentInput[] = [];
    for (const item of value) out.push(...contentFromValue(item, depth + 1));
    return out;
  }
  const record = value as Record<string, unknown>;
  const type = str(record['type']);
  if (type === 'text' && typeof record['text'] === 'string') {
    return record['text'] === '' ? [] : [{ type: 'text', text: record['text'] }];
  }
  const media = mediaFromBlock(record);
  if (media) return [{ type: 'media', media }];
  if (type === 'diff') return diffContent(record);
  if (type === 'content' && record['content'] !== undefined) {
    return contentFromValue(record['content'], depth + 1);
  }

  const out: ToolContentInput[] = [];
  if (record['content'] !== undefined) {
    out.push(...contentFromValue(record['content'], depth + 1));
  }
  const exitCode = num(record['exitCode']) ?? num(record['exit_code']) ?? num(record['exit']);
  for (const key of ['output', 'stdout', 'stderr'] as const) {
    const text = str(record[key]);
    if (text !== undefined && text !== '') {
      const annotated =
        key !== 'stderr' && exitCode !== undefined && exitCode !== 0 && !text.includes(`code ${exitCode}`)
          ? `${text}\n[exit code ${exitCode}]`
          : text;
      out.push({ type: 'text', text: annotated });
    }
  }
  const err = str(record['error']);
  if (
    err !== undefined &&
    err !== '' &&
    !out.some((item) => item.type === 'text' && item.text.includes(err))
  ) {
    out.push({ type: 'text', text: err });
  }
  if (out.length > 0) return out;

  for (const key of ['result', 'value', 'message']) {
    if (record[key] !== undefined && typeof record[key] !== 'object') {
      const text = str(record[key]);
      if (text !== undefined && text !== '') return [{ type: 'text', text }];
    }
  }
  if (Object.keys(record).length === 0) return [];
  return [{ type: 'text', text: JSON.stringify(redactInlineBinary(record), null, 2) }];
}

/** Convert a native tool result/input into canonical content entries. */
export function extractToolContent(value: unknown): ToolContentInput[] {
  return contentFromValue(value, 0);
}

function redactString(value: string): string {
  if (value.startsWith('data:') && DATA_URL_RE.test(value)) return '[inline media omitted]';
  if (value.length >= 512 && LONG_BASE64_RE.test(value)) return '[base64 omitted]';
  return value;
}

/** Deep-redact data URLs and long base64 fields from any raw payload. */
export function redactInlineBinary(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[truncated]';
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redactInlineBinary(item, depth + 1));
  if (!isRecord(value)) return value;
  const media = mediaFromBlock(value);
  if (media) {
    return {
      type: 'image',
      mimeType: media.mediaType,
      omitted: 'inline media moved to media store',
    };
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = redactInlineBinary(item, depth + 1);
  }
  return out;
}

export function containsInlineMedia(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (typeof value === 'string') {
    return value.startsWith('data:image/') || (value.length >= 512 && LONG_BASE64_RE.test(value));
  }
  if (Array.isArray(value)) return value.some((item) => containsInlineMedia(item, depth + 1));
  if (!isRecord(value)) return false;
  if (mediaFromBlock(value) !== undefined) return true;
  return Object.values(value).some((item) => containsInlineMedia(item, depth + 1));
}

/** Plain text from canonical content entries (joined by blank lines). */
export function readableContentText(content: readonly ToolContentInput[] | undefined): string | undefined {
  if (!content) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (item.type === 'text' && item.text !== '') parts.push(item.text);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}
