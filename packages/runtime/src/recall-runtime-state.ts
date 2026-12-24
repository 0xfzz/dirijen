/**
 * Pure state helpers for recall-runtime: native transcript selection/cache,
 * compaction detection, and once-per-session instruction injection.
 */
import type { Message, RecallSource, Session } from '@dirijen/protocol';

export interface NativeTranscriptCacheEntry {
  readonly stamp: string;
  readonly messages: Message[];
}

export function wantsNativeTranscript(
  session: Session,
  projectedLength: number,
  source?: RecallSource,
): boolean {
  return source !== undefined
    ? source !== 'dirijen-log'
    : session.nativeId !== null && (session.adopted === true || projectedLength === 0);
}

export function nativeTranscriptStamp(session: Session, headSeq: number): string {
  return `${session.id}|${session.nativeId}|${headSeq}`;
}

export function rememberNativeTranscript(
  cache: Map<string, NativeTranscriptCacheEntry>,
  sessionId: string,
  stamp: string,
  messages: Message[],
  maxEntries = 16,
): void {
  cache.set(sessionId, { stamp, messages });
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function hasCompactionMarker(messages: readonly Message[]): boolean {
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === 'compaction' && (block.status === 'completed' || block.status === 'started')) {
        return true;
      }
      if (block.type === 'text' && /^\[compact summary\b/.test(block.text.trim())) return true;
    }
  }
  return false;
}

export function claimInstructionInjection(sent: Set<string>, sessionId: string): boolean {
  if (sent.has(sessionId)) return false;
  sent.add(sessionId);
  return true;
}
