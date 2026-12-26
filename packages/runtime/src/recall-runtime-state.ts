/**
 * Pure state helpers for recall-runtime: native transcript selection/cache,
 * compaction detection, and once-per-session instruction injection.
 */
import type { Message, RecallSource, Session } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from './defaults.ts';
import { isCompactSummaryText } from './recall/compaction.ts';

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
  maxEntries = RUNTIME_DEFAULTS.recall.nativeCacheEntries,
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
      if (block.type === 'text' && isCompactSummaryText(block.text)) return true;
    }
  }
  return false;
}

export interface TranscriptSourceInput {
  readonly session: Session;
  readonly projectedLength: number;
  readonly requestedSource?: RecallSource;
}

export type TranscriptSourceDecision = 'native' | 'log';

/**
 * Decision table for transcript loading: explicit `dirijen-log` always reads
 * the projected log; explicit `native:*` reads the native history once when
 * the session has a native id; an unspecified source uses native only for
 * adopted sessions or empty projections.
 */
export function resolveTranscriptSourceDecision(input: TranscriptSourceInput): TranscriptSourceDecision {
  if (input.requestedSource === 'dirijen-log') return 'log';
  if (input.requestedSource !== undefined) {
    return input.session.nativeId !== null ? 'native' : 'log';
  }
  if (input.session.nativeId === null) return 'log';
  return wantsNativeTranscript(input.session, input.projectedLength) ? 'native' : 'log';
}

export function claimInstructionInjection(sent: Set<string>, sessionId: string): boolean {
  if (sent.has(sessionId)) return false;
  sent.add(sessionId);
  return true;
}
