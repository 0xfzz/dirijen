/**
 * Coalesced stream-delta buffer used by the runtime search index.
 */
import { RUNTIME_DEFAULTS } from '../defaults.ts';

export interface PendingDelta {
  kind: 'text' | 'thinking';
  seq: number;
  content: string;
}

export function appendPendingDelta(
  map: Map<string, PendingDelta>,
  sessionId: string,
  kind: PendingDelta['kind'],
  seq: number,
  text: string,
  flush: (sessionId: string, map: Map<string, PendingDelta>) => void,
  maxContent: number = RUNTIME_DEFAULTS.store.deltaMaxChars,
): void {
  let pending = map.get(sessionId);
  if (pending !== undefined && pending.kind !== kind) {
    flush(sessionId, map);
    pending = undefined;
  }
  if (pending === undefined) {
    map.set(sessionId, { kind, seq, content: text });
  } else {
    pending.content += text;
  }
  const current = map.get(sessionId);
  if (current !== undefined && current.content.length >= maxContent) flush(sessionId, map);
}
