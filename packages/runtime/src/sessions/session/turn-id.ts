/**
 * Persisted turn ids (`turn_N`).
 *
 * Turn ids are durable: they stamp `prompt.submitted`/`steer.sent` runtime
 * events, agent events, rollback targets, and transcript grouping. A
 * process-local counter would restart at 1 after a crash and collide with
 * restored turns, so the next id is derived from the sequence already present
 * in the persisted log (or the retained bus mirror when no log tail is passed).
 */

import type { StreamItem } from '@dirijen/protocol';

export const TURN_ID_PREFIX = 'turn_';

const TURN_ID_RE = /^turn_(\d+)$/;

/** Parse the numeric sequence of a `turn_N` id, or null for any other shape. */
export function parseTurnSequence(id: string): number | null {
  const match = TURN_ID_RE.exec(id);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function formatTurnId(sequence: number): string {
  return `${TURN_ID_PREFIX}${sequence}`;
}

function turnIdOf(item: StreamItem): string | undefined {
  if (item.stream === 'agent') return item.turnId;
  const event = item.event as { turnId?: unknown };
  return typeof event.turnId === 'string' ? event.turnId : undefined;
}

/** Highest `turn_N` sequence present in a stream/log slice, or 0 when none. */
export function maxTurnSequence(items: readonly StreamItem[]): number {
  let max = 0;
  for (const item of items) {
    const id = turnIdOf(item);
    if (id === undefined) continue;
    const sequence = parseTurnSequence(id);
    if (sequence !== null && sequence > max) max = sequence;
  }
  return max;
}

export interface TurnIdAllocator {
  next(): string;
}

/** Allocate monotonically increasing `turn_N` ids starting after `restoredMax`. */
export function createTurnIdAllocator(restoredMax = 0): TurnIdAllocator {
  let counter = Number.isFinite(restoredMax) ? Math.max(0, Math.floor(restoredMax)) : 0;
  return {
    next() {
      counter += 1;
      return formatTurnId(counter);
    },
  };
}
