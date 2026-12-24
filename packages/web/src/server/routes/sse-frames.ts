/**
 * Pure SSE frame delta merging. Kept free of Effect/Hono/Node HTTP imports so
 * the production rules can be imported directly by the TLA-ts model.
 */
import type { StreamItem } from '@dirijen/web-sdk';

/** One not-yet-published SSE frame (already seq-deduped by the caller). */
export interface PendingSseFrame {
  readonly item: StreamItem;
  readonly eventId: string;
  readonly bytes?: Uint8Array | undefined;
}

type DeltaEvent = {
  readonly type: 'text.delta' | 'thinking.delta';
  readonly text: string;
  readonly agentId?: string;
};

/** Only streaming text/thinking deltas are ever buffered; everything else is immediate. */
export function isCoalescableDelta(item: StreamItem): boolean {
  return (
    item.stream === 'agent' && (item.event.type === 'text.delta' || item.event.type === 'thinking.delta')
  );
}

function deltaEventOf(item: StreamItem): DeltaEvent | null {
  if (item.stream !== 'agent') return null;
  const event = item.event;
  if (event.type === 'text.delta' || event.type === 'thinking.delta') return event;
  return null;
}

function deltaTextOf(item: StreamItem): string | null {
  return deltaEventOf(item)?.text ?? null;
}

function compatibleDeltas(a: StreamItem, b: StreamItem): boolean {
  const eventA = deltaEventOf(a);
  const eventB = deltaEventOf(b);
  if (eventA === null || eventB === null) return false;
  if (a.stream !== 'agent' || b.stream !== 'agent') return false;
  if (eventA.type !== eventB.type) return false;
  if (a.sessionId !== b.sessionId) return false;
  if (a.adapterId !== b.adapterId) return false;
  if (a.parentSessionId !== b.parentSessionId) return false;
  if (a.turnId !== b.turnId) return false;
  return eventA.agentId === eventB.agentId;
}

/**
 * Merge consecutive same-turn text/thinking deltas into a single frame with
 * concatenated text and the LAST delta's `seq`/`at` (so the client's resume
 * cursor stays at the highest sequence number). Non-delta items and deltas for
 * different turns/agents/adapters/sessions are left untouched and order is
 * preserved. The optional encoder adds wire bytes; callers that only need the
 * semantic frames (including formal models) can omit it.
 */
export function mergeDeltaFrames(
  frames: readonly PendingSseFrame[],
  encode?: (item: StreamItem, eventId: string) => Uint8Array,
): PendingSseFrame[] {
  if (frames.length <= 1) return [...frames];
  const out: PendingSseFrame[] = [];
  let pending: PendingSseFrame | null = null;
  let lastFrame: PendingSseFrame | null = null;
  let text = '';
  const flush = (): void => {
    if (pending === null || lastFrame === null) return;
    if (pending === lastFrame) {
      out.push(pending);
    } else {
      const item = lastFrame.item;
      const event = deltaEventOf(item);
      if (item.stream === 'agent' && event !== null) {
        const mergedItem: StreamItem = {
          ...item,
          event: { ...event, text },
        };
        out.push({
          item: mergedItem,
          eventId: lastFrame.eventId,
          ...(encode !== undefined ? { bytes: encode(mergedItem, lastFrame.eventId) } : {}),
        });
      } else {
        out.push(pending, lastFrame);
      }
    }
    pending = null;
    lastFrame = null;
    text = '';
  };
  for (const frame of frames) {
    const textPart = deltaTextOf(frame.item);
    if (textPart === null) {
      flush();
      out.push(frame);
      continue;
    }
    if (pending !== null && lastFrame !== null && compatibleDeltas(pending.item, frame.item)) {
      lastFrame = frame;
      text += textPart;
    } else {
      flush();
      pending = frame;
      lastFrame = frame;
      text = textPart;
    }
  }
  flush();
  return out;
}
