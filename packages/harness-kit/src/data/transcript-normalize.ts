/**
 * Shared, harness-neutral transcript normalization helpers used by adapter
 * history/projection normalizers.
 *
 * Rules are purely textual and data-driven: ANSI/control cleanup, injected
 * XML-like noise block stripping, pure-markup detection, line-number prefix
 * removal (Read-style output), and inline base64/media placeholder substitution.
 * Every helper is idempotent so repeated normalization never changes content.
 */

import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  RunOptions,
  SessionLaunch,
} from '@dirijen/protocol/adapter';
import { fnv1a32Hex, isRecord } from '@dirijen/protocol/adapter';

const NOISE_BLOCK_TAGS = new Set([
  'system-reminder',
  'system_reminder',
  'ide_opened_file',
  'ide_selection',
  'command-message',
  'task-notification',
  'environment_details',
  'background-result',
]);
const NOISE_WRAPPER_TAGS = ['command-name', 'command-args'] as const;
const LINE_NUMBER_PREFIX_RE = /^[ \t]*\d+(?:→|\t|\|[ \t]*|:[ \t]+| {2,})/;

function stripAnsiAndControls(text: string): string {
  let out = text.includes('\r') ? text.replace(/\r/g, '') : text;
  if (out.includes(String.fromCharCode(0x1b))) {
    const ansi = new RegExp(`${String.fromCharCode(0x1b)}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])`, 'g');
    out = out.replace(ansi, '');
  }
  const control = new RegExp(
    `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-${String.fromCharCode(0x9f)}]`,
    'g',
  );
  return out.replace(control, '');
}

function mediaKindOf(mediaType: string): 'image' | 'document' {
  return mediaType.toLowerCase().startsWith('image/') ? 'image' : 'document';
}

function mediaExtension(mediaType: string, kind: 'image' | 'document'): string {
  const slash = mediaType.indexOf('/');
  const raw = slash < 0 ? '' : (mediaType.slice(slash + 1).split('+')[0] ?? '');
  const ext = raw === 'jpeg' ? 'jpg' : raw;
  return ext !== '' && /^[a-z0-9]+$/.test(ext) ? ext : kind === 'image' ? 'png' : 'bin';
}

/** Stable synthetic media placeholder (`[image: artifact_<hash>.<ext>]`). */
export function mediaPlaceholder(kind: 'image' | 'document', mediaType?: string, data?: string): string {
  if (data === undefined || data === '') return kind === 'image' ? '[image]' : '[document]';
  const effectiveType = mediaType ?? (kind === 'image' ? 'image/png' : 'application/octet-stream');
  return `[${kind}: artifact_${fnv1a32Hex(data)}.${mediaExtension(effectiveType, kind)}]`;
}

/** Remove ANSI escapes, CR and control characters. */
export function sanitizeTranscriptText(text: string): string {
  return text === '' ? text : stripAnsiAndControls(text);
}

function isNoiseBlockTag(tag: string): boolean {
  const lower = tag.toLowerCase();
  return (
    NOISE_BLOCK_TAGS.has(lower) ||
    lower.endsWith('-reminder') ||
    lower.endsWith('_reminder') ||
    lower.startsWith('local-command-')
  );
}

/** Strip injected XML-like noise blocks and unwrap command metadata tags. */
export function stripTranscriptNoise(text: string): string {
  let out = text;
  for (;;) {
    let changed = false;
    const paired = /<([A-Za-z][\w:-]*)(?:\s[^<>]*)?>([\s\S]*?)<\/\1\s*>\s*/g;
    const next = out.replace(paired, (match, rawTag: string) => {
      if (!isNoiseBlockTag(rawTag)) return match;
      changed = true;
      return '';
    });
    out = next;
    if (!changed) break;
  }
  let changed = false;
  const standalone = /<(\/?)([A-Za-z][\w:-]*)(?:\s[^<>]*)?\/?>/g;
  const wrapper = new RegExp(`</?(?:${NOISE_WRAPPER_TAGS.join('|')})(?:\\s[^<>]*)?>`, 'gi');
  const unwrapped = out
    .replace(standalone, (match, _slash: string, tag: string) => {
      if (!isNoiseBlockTag(tag)) return match;
      changed = true;
      return '';
    })
    .replace(wrapper, () => {
      changed = true;
      return '';
    });
  if (changed) out = unwrapped;
  return out.replace(/\n{3,}/g, '\n\n');
}

/** True when text has no visible prose outside markup tags/comments. */
export function isPureMarkupText(text: string): boolean {
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const withoutTags = withoutComments.replace(/<\/?[A-Za-z!][^<>]*>/g, '');
  return withoutTags.trim() === '';
}

/** Remove leading `N→`, `N:`, `N|`, `N<TAB>` or `N  ` line-number prefixes. */
export function stripTranscriptLinePrefixes(text: string): string {
  if (text === '') return text;
  return text
    .split('\n')
    .map((line) => {
      let out = line;
      for (;;) {
        const next = out.replace(LINE_NUMBER_PREFIX_RE, '');
        if (next === out) return out;
        out = next;
      }
    })
    .join('\n');
}

/** Replace inline data-URL/base64 blobs with stable synthetic placeholders. */
export function replaceTranscriptMediaText(text: string): string {
  if (!text.includes('data:') && text.length < 512) return text;
  const dataUrl = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/=]*)/gi;
  let out = text.replace(dataUrl, (_match, mediaType: string, data: string) => {
    if (data === '') return _match;
    return mediaPlaceholder(mediaKindOf(mediaType), mediaType, data);
  });
  const longBase64 = /[A-Za-z0-9+/]{512,}={0,2}/g;
  out = out.replace(longBase64, () => `[base64 omitted]`);
  return out;
}

function parseDataUrl(value: string): { mediaType?: string; data: string } | undefined {
  const parsed = /^data:([^;,]+)?;base64,([a-z0-9+/=]*)$/i.exec(value);
  if (!parsed) return undefined;
  return { ...(parsed[1] !== undefined ? { mediaType: parsed[1] } : {}), data: parsed[2] ?? '' };
}

function mediaMimeType(
  record: Record<string, unknown>,
  source: Record<string, unknown> | undefined,
): string | undefined {
  const candidates = [
    source?.['media_type'],
    source?.['mediaType'],
    record['mimeType'],
    record['mediaType'],
    record['media_type'],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '') return candidate;
  }
  return undefined;
}

function mediaUrlField(record: Record<string, unknown>): string | undefined {
  const direct = record['url'] ?? record['image'];
  if (typeof direct === 'string') return direct;
  const imageUrl = record['image_url'];
  if (typeof imageUrl === 'string') return imageUrl;
  if (isRecord(imageUrl) && typeof imageUrl['url'] === 'string') return imageUrl['url'];
  return undefined;
}

function isMediaRecordShape(parts: {
  type: string;
  sourceType: string;
  mime: string | undefined;
  fromUrl: boolean;
  fromData: boolean;
}): boolean {
  return (
    parts.type === 'image' ||
    parts.type === 'image_url' ||
    parts.type === 'document' ||
    parts.sourceType === 'base64' ||
    parts.mime?.startsWith('image/') === true ||
    parts.fromUrl ||
    parts.fromData
  );
}

function mediaKindFor(type: string, mime: string | undefined): 'image' | 'document' {
  return type === 'document' || (mime !== undefined && !mime.startsWith('image/')) ? 'document' : 'image';
}

function mediaDataFor(parts: {
  sourceType: string;
  sourceData: string | undefined;
  fromUrl: { data: string } | undefined;
  fromData: { data: string } | undefined;
  directData: string | undefined;
}): string | undefined {
  if (parts.sourceType === 'base64') return parts.sourceData;
  if (parts.fromUrl !== undefined) return parts.fromUrl.data;
  if (parts.fromData !== undefined) return parts.fromData.data;
  return parts.directData;
}

function mediaRecordPlaceholder(
  record: Record<string, unknown>,
): { kind: 'image' | 'document'; mediaType?: string; data?: string } | undefined {
  const type = typeof record['type'] === 'string' ? record['type'].toLowerCase() : '';
  const source = isRecord(record['source']) ? record['source'] : undefined;
  const sourceType = typeof source?.['type'] === 'string' ? source['type'].toLowerCase() : '';
  const sourceData = typeof source?.['data'] === 'string' ? source['data'] : undefined;
  const mime = mediaMimeType(record, source);
  const urlValue = mediaUrlField(record);
  const directData = typeof record['data'] === 'string' ? record['data'] : undefined;
  const fromUrl = urlValue === undefined ? undefined : parseDataUrl(urlValue);
  const fromData = directData === undefined ? undefined : parseDataUrl(directData);
  const shape = {
    type,
    sourceType,
    mime,
    fromUrl: fromUrl !== undefined,
    fromData: fromData !== undefined,
  };
  if (!isMediaRecordShape(shape)) return undefined;
  const kind = mediaKindFor(type, mime);
  const mediaType =
    fromUrl?.mediaType ??
    fromData?.mediaType ??
    mime ??
    (kind === 'image' ? 'image/png' : 'application/octet-stream');
  const data = mediaDataFor({ sourceType, sourceData, fromUrl, fromData, directData });
  return { kind, mediaType, ...(data !== undefined ? { data } : {}) };
}

/** Recursively replace structured media/base64 values with placeholder strings. */
export function sanitizeTranscriptMedia(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[truncated]';
  if (typeof value === 'string') return replaceTranscriptMediaText(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeTranscriptMedia(item, depth + 1));
  if (!isRecord(value)) return value;
  const media = mediaRecordPlaceholder(value);
  if (media !== undefined) {
    return mediaPlaceholder(media.kind, media.mediaType, media.data);
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, key, {
      value: sanitizeTranscriptMedia(item, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** Sanitize, strip injected noise and replace inline media in one idempotent pass. */
export function normalizeTranscriptText(text: string): string {
  if (text === '') return text;
  return replaceTranscriptMediaText(stripTranscriptNoise(sanitizeTranscriptText(text)));
}

/** Normalize a user turn; returns undefined when it is blank or pure markup. */
export function normalizeTranscriptUserText(text: string): string | undefined {
  const normalized = normalizeTranscriptText(text);
  if (normalized.trim() === '' || isPureMarkupText(normalized)) return undefined;
  return normalized;
}

/** Normalize tool output: text cleanup, media placeholders, Read-style prefixes. */
export function normalizeTranscriptToolOutput(text: string): string {
  if (text === '') return text;
  return stripTranscriptLinePrefixes(normalizeTranscriptText(text));
}

/** Normalize the string-bearing fields of one projected agent event. */
export function normalizeTranscriptEvent(event: AgentEvent): AgentEvent {
  switch (event.type) {
    case 'text.delta':
    case 'thinking.delta':
      return { ...event, text: normalizeTranscriptText(event.text) };
    case 'tool.call': {
      const input = event.input === undefined ? undefined : sanitizeTranscriptMedia(event.input);
      return {
        ...event,
        ...(event.title === undefined ? {} : { title: normalizeTranscriptText(event.title) }),
        ...(input === undefined ? {} : { input }),
      };
    }
    case 'tool.progress':
      return { ...event, output: normalizeTranscriptText(event.output) };
    case 'tool.result': {
      const result = event.result === undefined ? undefined : sanitizeTranscriptMedia(event.result);
      return {
        ...event,
        ...(event.title === undefined ? {} : { title: normalizeTranscriptText(event.title) }),
        ...(result === undefined ? {} : { result }),
      };
    }
    case 'error':
      return { ...event, message: normalizeTranscriptText(event.message) };
    case 'notice':
      return { ...event, message: normalizeTranscriptText(event.message) };
    case 'retry':
      return { ...event, reason: normalizeTranscriptText(event.reason) };
    case 'session.info':
      return event.title === undefined ? event : { ...event, title: normalizeTranscriptText(event.title) };
    default:
      return event;
  }
}

/** Normalize a synchronously yielded sequence of projected transcript events. */
export function normalizeTranscriptEvents(events: readonly AgentEvent[]): AgentEvent[] {
  return events.map(normalizeTranscriptEvent);
}

function wrapSession(session: AgentSession, normalize: (event: AgentEvent) => AgentEvent): AgentSession {
  const wrapped: AgentSession = {
    ...session,
    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      for await (const event of session.send(turn)) yield normalize(event);
    },
    close: () => session.close(),
  };
  if (session.bootstrap !== undefined) {
    wrapped.bootstrap = async () => (await session.bootstrap?.())?.map(normalize) ?? [];
  }
  if (session.compact !== undefined) {
    wrapped.compact = () => {
      const source = session.compact?.();
      return (async function* () {
        if (source !== undefined) {
          for await (const event of source) yield normalize(event);
        }
      })();
    };
  }
  if (session.shell !== undefined) {
    wrapped.shell = (command: string) => {
      const source = session.shell?.(command);
      return (async function* () {
        if (source !== undefined) {
          for await (const event of source) yield normalize(event);
        }
      })();
    };
  }
  return wrapped;
}

/** Wrap an adapter so projected transcript events pass through normalization. */
export function withNormalizedTranscriptEvents(
  adapter: AgentAdapter,
  normalize: (event: AgentEvent) => AgentEvent = normalizeTranscriptEvent,
): AgentAdapter {
  const out: AgentAdapter = {
    ...adapter,
    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      for await (const event of adapter.run(opts)) yield normalize(event);
    },
  };
  const openSession = adapter.openSession;
  if (openSession !== undefined) {
    out.openSession = async (launch: SessionLaunch) =>
      wrapSession(await openSession.call(adapter, launch), normalize);
  }
  return out;
}
