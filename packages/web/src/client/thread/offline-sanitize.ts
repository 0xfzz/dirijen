/**
 * Offline-cache hygiene for transcript seeds: inline base64/data URLs never
 * enter browser storage, and oversized tool payloads are truncated rather than
 * evicting every other cached session. Media references (mediaId URLs) survive.
 */
import type { Message } from '@dirijen/web-sdk';
import { redactInlineMediaText } from '../lib/redaction.ts';

const MAX_STRING_CHARS = 16_000;
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 256;

function sanitizeString(value: string): string {
  const redacted = redactInlineMediaText(value);
  if (redacted !== value) return redacted;
  if (value.length > MAX_STRING_CHARS) {
    return `${value.slice(0, MAX_STRING_CHARS)}\n[truncated for offline cache]`;
  }
  return value;
}

export function sanitizeCacheValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[truncated]';
  if (typeof value === 'string') return sanitizeString(value);
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeCacheValue(item, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) out.push('[truncated]');
    return out;
  }
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    out[key] = sanitizeCacheValue(item, depth + 1);
  }
  return out;
}

/** Sanitize one cached transcript message (shape-preserving for the wire decoder). */
export function sanitizeMessageForCache(message: Message): Message {
  return {
    ...message,
    blocks: message.blocks.map((block) => sanitizeCacheValue(block) as Message['blocks'][number]),
    ...(message.attachments !== undefined
      ? {
          attachments: sanitizeCacheValue(message.attachments) as NonNullable<Message['attachments']>,
        }
      : {}),
    ...(message.sessionMentions !== undefined
      ? {
          sessionMentions: sanitizeCacheValue(message.sessionMentions) as NonNullable<
            Message['sessionMentions']
          >,
        }
      : {}),
    ...(message.promptReferences !== undefined
      ? {
          promptReferences: sanitizeCacheValue(message.promptReferences) as NonNullable<
            Message['promptReferences']
          >,
        }
      : {}),
    ...(message.coordinationTargets !== undefined
      ? {
          coordinationTargets: sanitizeCacheValue(message.coordinationTargets) as NonNullable<
            Message['coordinationTargets']
          >,
        }
      : {}),
  };
}

export function sanitizeMessagesForCache(messages: readonly Message[]): Message[] {
  return messages.map(sanitizeMessageForCache);
}
