/**
 * Runtime media ingestion: turns transient inline image payloads on tool
 * events into content-addressed media references *before* the event reaches
 * the bus, SQLite log, SSE or transcript projection. Defense-in-depth also
 * redacts inline binary blobs from legacy raw input/result fields.
 */
import { decodeMediaPayload, type MediaStorePort, type StoredMediaInfo } from '@dirijen/platform';
import {
  type AgentEvent,
  assertNever,
  ensureToolActivity,
  errorMessage,
  type StreamItem,
  type ToolActivityInput,
  type ToolContentInput,
  type ToolMediaInput,
  type ToolMediaRef,
} from '@dirijen/protocol';
import { type MediaLimits, resolveMediaLimits } from './config/limits.ts';

const DATA_URL_PREFIX_RE = /^data:([^;,]+)?(?:;base64)?,/i;
const EMBEDDED_DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]{16,}/gi;
function longBase64Re(minLength: number): RegExp {
  return new RegExp(`^[A-Za-z0-9+/=\\r\\n]{${minLength},}$`);
}

/** Typed failure when the media store cannot persist an inline payload. */
export class MediaStoreError extends Error {
  readonly code = 'MEDIA_STORE_FAILED' as const;
  readonly mediaType: string;
  readonly storeCause: unknown;

  constructor(mediaType: string, cause: unknown) {
    super(`media store failed for ${mediaType}: ${errorMessage(cause)}`);
    this.name = 'MediaStoreError';
    this.mediaType = mediaType;
    this.storeCause = cause;
  }
}

export type MediaStoreErrorReporter = (error: MediaStoreError) => void;

function sanitizeString(value: string, limits: MediaLimits): string {
  if (DATA_URL_PREFIX_RE.test(value)) return '[inline media omitted]';
  if (
    value.length >= limits.inlineBase64MinLength &&
    longBase64Re(limits.inlineBase64MinLength).test(value)
  ) {
    return '[base64 omitted]';
  }
  if (value.includes('data:image/')) return value.replace(EMBEDDED_DATA_URL_RE, '[inline media omitted]');
  return value;
}

function isImageBlock(record: Record<string, unknown>): boolean {
  const type = record['type'];
  if (type === 'image' || type === 'image_url') return true;
  const source = record['source'];
  if (typeof source === 'object' && source !== null && !Array.isArray(source)) {
    if ((source as Record<string, unknown>)['type'] === 'base64') return true;
  }
  const mime = record['mimeType'] ?? record['mediaType'] ?? record['media_type'];
  return typeof mime === 'string' && mime.toLowerCase().startsWith('image/');
}

function redactValue(value: unknown, limits: MediaLimits, depth = 0): unknown {
  if (depth > limits.redactDepth) return '[truncated]';
  if (typeof value === 'string') return sanitizeString(value, limits);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, limits, depth + 1));
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const imageBlock = isImageBlock(record);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (
      typeof item === 'string' &&
      (imageBlock || item.length >= limits.inlineBase64MinLength || item.startsWith('data:'))
    ) {
      if (key === 'data' || key === 'url' || key === 'image_url' || item.startsWith('data:')) {
        out[key] = sanitizeString(item, limits);
        continue;
      }
    }
    out[key] = redactValue(item, limits, depth + 1);
  }
  return out;
}

function mediaRefFromStored(stored: ToolMediaRef | StoredMediaInfo): ToolMediaRef {
  return {
    mediaId: stored.mediaId,
    mediaType: stored.mediaType,
    ...(stored.name !== undefined ? { name: stored.name } : {}),
    ...(stored.width !== undefined ? { width: stored.width } : {}),
    ...(stored.height !== undefined ? { height: stored.height } : {}),
    ...(stored.bytes !== undefined ? { bytes: stored.bytes } : {}),
  };
}

async function ingestMediaInput(
  input: ToolMediaInput,
  store: MediaStorePort | undefined,
  reportError?: MediaStoreErrorReporter,
): Promise<ToolMediaRef | undefined> {
  if (store === undefined) return undefined;
  const decoded = decodeMediaPayload(input.data, input.mediaType);
  if (decoded === undefined) return undefined;
  const mediaType = decoded.mediaType ?? input.mediaType;
  try {
    const stored = await store.put({
      data: decoded.bytes,
      mediaType,
      ...(input.name !== undefined ? { name: input.name } : {}),
    });
    if (stored === undefined) {
      reportError?.(new MediaStoreError(mediaType, new Error('media store rejected payload')));
      return undefined;
    }
    return mediaRefFromStored(stored);
  } catch (error) {
    reportError?.(new MediaStoreError(mediaType, error));
    return undefined;
  }
}

function omittedMediaText(input: ToolMediaInput): string {
  const name = input.name === undefined || input.name === '' ? '' : ` '${input.name}'`;
  return `[image${name} could not be stored]`;
}

async function ingestContent(
  content: readonly ToolContentInput[],
  store: MediaStorePort | undefined,
  limits: MediaLimits,
  reportError?: MediaStoreErrorReporter,
): Promise<ToolContentInput[]> {
  const out: ToolContentInput[] = [];
  for (const item of content) {
    switch (item.type) {
      case 'media': {
        if ('media' in item) {
          const ref = await ingestMediaInput(item.media, store, reportError);
          out.push(
            ref === undefined
              ? { type: 'text', text: omittedMediaText(item.media) }
              : { type: 'media', ...ref },
          );
        } else {
          out.push({ type: 'media', ...mediaRefFromStored(item) });
        }
        break;
      }
      case 'text':
        out.push({
          ...item,
          text: sanitizeString(item.text, limits),
        });
        break;
      case 'markdown':
        out.push({
          ...item,
          markdown: sanitizeString(item.markdown, limits),
        });
        break;
      case 'code':
        out.push({
          ...item,
          code: sanitizeString(item.code, limits),
        });
        break;
      case 'checklist':
        out.push({
          ...item,
          items: item.items.map((entry) => ({
            ...entry,
            label: sanitizeString(entry.label, limits),
            ...(entry.detail !== undefined ? { detail: sanitizeString(entry.detail, limits) } : {}),
          })),
        });
        break;
      case 'table':
        out.push({
          ...item,
          columns: item.columns.map((col) => sanitizeString(col, limits)),
          rows: item.rows.map((row) => row.map((cell) => sanitizeString(cell, limits))),
        });
        break;
      case 'diff':
        out.push(item);
        break;
      default:
        assertNever(item, 'unhandled tool content');
    }
  }
  return out;
}

async function ingestActivity(
  activity: ToolActivityInput,
  store: MediaStorePort | undefined,
  limits: MediaLimits,
  reportError?: MediaStoreErrorReporter,
): Promise<ToolActivityInput> {
  const content =
    activity.content === undefined
      ? undefined
      : await ingestContent(activity.content, store, limits, reportError);
  const error = activity.error === undefined ? undefined : sanitizeString(activity.error, limits);
  const input = activity.input === undefined ? undefined : redactValue(activity.input, limits);
  return {
    ...activity,
    ...(input !== undefined ? { input } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

/**
 * Normalize one adapter event before it is published/persisted. Non-tool
 * events pass through untouched; tool events get transient media stored as
 * references, raw inline binary redacted, and a guaranteed `activity` envelope.
 */
export async function ingestToolEvent(
  event: AgentEvent,
  store: MediaStorePort | undefined,
  reportError?: MediaStoreErrorReporter,
  limitOverrides?: Partial<MediaLimits>,
): Promise<AgentEvent> {
  const limits = resolveMediaLimits(limitOverrides);
  switch (event.type) {
    case 'tool.progress': {
      const output = sanitizeString(event.output, limits);
      return output === event.output ? event : { ...event, output };
    }
    case 'tool.call':
    case 'tool.result': {
      const redactedInput = event.input !== undefined ? redactValue(event.input, limits) : undefined;
      const redactedResult =
        event.type === 'tool.result' && event.result !== undefined
          ? redactValue(event.result, limits)
          : undefined;
      const activity =
        event.activity === undefined
          ? ensureToolActivity({
              type: 'tool_call',
              id: event.id,
              name: event.name ?? '',
              status: event.type === 'tool.result' ? event.status : 'in_progress',
              ...(redactedInput !== undefined ? { input: redactedInput } : {}),
              ...(redactedResult !== undefined ? { result: redactedResult } : {}),
              ...(event.title !== undefined ? { title: event.title } : {}),
              ...(event.kind !== undefined ? { kind: event.kind } : {}),
              ...(event.locations !== undefined ? { locations: event.locations } : {}),
            })
          : await ingestActivity(event.activity, store, limits, reportError);
      if (event.type === 'tool.call') {
        return {
          ...event,
          activity,
          ...(redactedInput !== undefined ? { input: redactedInput } : {}),
        };
      }
      return {
        ...event,
        activity,
        ...(redactedInput !== undefined ? { input: redactedInput } : {}),
        ...(redactedResult !== undefined ? { result: redactedResult } : {}),
      };
    }
    // Non-tool events pass through untouched.
    case 'session.started':
    case 'turn.started':
    case 'text.delta':
    case 'thinking.delta':
    case 'diff':
    case 'subagent.started':
    case 'subagent.finished':
    case 'plan':
    case 'commands':
    case 'session.info':
    case 'config':
    case 'mcp.servers':
    case 'suggestions':
    case 'task.started':
    case 'task.updated':
    case 'task.finished':
    case 'compaction':
    case 'permission.request':
    case 'usage':
    case 'state':
    case 'turn.completed':
    case 'error':
    case 'notice':
    case 'retry':
    case 'quota':
    case 'raw':
      return event;
    default:
      return assertNever(event, 'unhandled media event');
  }
}

/** All persisted media references referenced by a stream item, for GC. */
export function mediaIdsFromStreamItem(item: StreamItem): string[] {
  if (item.stream !== 'agent') return [];
  const event = item.event;
  if (event.type !== 'tool.call' && event.type !== 'tool.result') return [];
  const content = event.activity?.content;
  if (content === undefined) return [];
  const ids: string[] = [];
  for (const entry of content) {
    if (entry.type === 'media' && !('media' in entry)) ids.push(entry.mediaId);
  }
  return ids;
}
