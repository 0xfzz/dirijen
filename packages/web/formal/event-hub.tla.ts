/**
 * DIRECT — exercises `packages/web/src/client/hooks/event-hub.ts`
 * (`createEventHub`: transport `onOpen`/`onError`/`onItem`, `status`, `recent`,
 * `close`), using a fake `EventsApi` transport.
 *
 * State: one event hub, fake transport callbacks, connection status, ring
 * bookkeeping (`steps`, `pushedCount`, `maxPushedSeq`, `lastPushedSeq`,
 * `smallPushedSeqs`, `bursted`, fake-stream `closed`).
 * Bounds: up to 3 single i/o actions (events seq 1..3, runtime state or agent
 * text.delta); one bulk burst of 301 or 305 sequential events may run instead
 * (so ring wrap at MAX_RECENT_EVENTS = 300 is reachable); `close` is terminal.
 * Assumption: the transport obeys `EventStream.close()` and delivers no
 * callbacks after close; the fake close callback only flips its own flag.
 * No constraints or symmetry reductions.
 * Exclusions: React `useSyncExternalStore`/`useEventStatus`, subscriber
 * delivery and listener cleanup (Set callbacks), transport reconnect/backfill.
 */
import type { StreamItem } from '@dirijen/web-sdk';
import { createEventHub } from '../src/client/hooks/event-hub.ts';

type Seq = 1 | 2 | 3;
type ItemKind = 'state' | 'delta';
type BurstCount = 301 | 305;
const MAX_RECENT = 300;

const itemFor = (seq: number, kind: ItemKind): StreamItem =>
  kind === 'state'
    ? {
        stream: 'runtime',
        seq,
        at: seq,
        sessionId: 's1',
        event: { type: 'session.state', sessionId: 's1', state: 'idle' },
      }
    : {
        stream: 'agent',
        seq,
        at: seq,
        sessionId: 's1',
        adapterId: 'a1',
        parentSessionId: null,
        turnId: 'turn_1',
        event: { type: 'text.delta', text: 'x' },
      };

let openedHandler: (() => void) | null = null;
let errorHandler: ((error: unknown, attempt: number) => void) | null = null;
let itemHandler: ((item: StreamItem) => void) | null = null;
let closed = false;
let steps = 0;
let pushedCount = 0;
let maxPushedSeq = 0;
let lastPushedSeq = 0;
let smallPushedSeqs: Seq[] = [];
let bursted = false;

const hub = createEventHub({
  events(opts) {
    openedHandler = opts?.onOpen ?? null;
    errorHandler = opts?.onError ?? null;
    itemHandler = opts?.onItem ?? null;
    return {
      close() {
        closed = true;
      },
      lastSeq: 0,
      closed: false,
    };
  },
});

export const open = () => {
  if (closed || steps >= 3) return;
  steps += 1;
  if (openedHandler !== null) openedHandler();
};

export const fail = () => {
  if (closed || steps >= 3) return;
  steps += 1;
  if (errorHandler !== null) errorHandler(new Error('dropped'), 1);
};

export const item = (seq: Seq, kind: ItemKind) => {
  if (closed || bursted || steps >= 3) return;
  steps += 1;
  pushedCount += 1;
  lastPushedSeq = seq;
  if (seq > maxPushedSeq) maxPushedSeq = seq;
  smallPushedSeqs = [...smallPushedSeqs, seq];
  if (itemHandler !== null) itemHandler(itemFor(seq, kind));
};

export const burst = (count: BurstCount, kind: ItemKind) => {
  if (closed || bursted || steps !== 0 || pushedCount !== 0) return;
  bursted = true;
  steps += 1;
  pushedCount = count;
  maxPushedSeq = count;
  lastPushedSeq = count;
  let i = 1;
  while (i <= count) {
    if (itemHandler !== null) itemHandler(itemFor(i, kind));
    i += 1;
  }
};

export const close = () => {
  if (closed) return;
  hub.close();
};

export const ringNeverExceedsCapacity = () => hub.recent().length <= MAX_RECENT;

export const lastSeqTracksMaximumSeq = () => hub.status().lastSeq === maxPushedSeq;

export const connectedImpliesNoError = () => !hub.status().connected || hub.status().error === null;

export const closedHubHasEmptyRing = () => !closed || hub.recent().length === 0;

export const ringHoldsPushedOrder = () => {
  if (closed) return true;
  const ring = hub.recent();
  if (bursted) {
    if (ring.length !== MAX_RECENT) return false;
    for (let i = 0; i < MAX_RECENT; i += 1) {
      const entry = ring[i];
      const expected = lastPushedSeq - (MAX_RECENT - 1) + i;
      if (entry === undefined || entry.seq !== expected || entry.at !== expected) return false;
    }
    const last = ring[MAX_RECENT - 1];
    return last !== undefined && last.seq === lastPushedSeq;
  }
  if (ring.length !== pushedCount) return false;
  for (let i = 0; i < ring.length; i += 1) {
    const entry = ring[i];
    if (entry === undefined || entry.seq !== smallPushedSeqs[i] || entry.at !== smallPushedSeqs[i]) {
      return false;
    }
  }
  if (pushedCount > 0) {
    const last = ring[ring.length - 1];
    if (last === undefined || last.seq !== lastPushedSeq) return false;
  }
  return true;
};
