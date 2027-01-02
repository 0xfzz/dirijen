/**
 * DIRECT + MODELED — DIRECT calls to `packages/runtime/src/store/sessions.ts`
 * (`putSessionInMemory`, `touchSessionInMemory`, `deleteSessionInMemory`) over
 * in-memory Maps built from model state for session `s1`, with a fixed
 * observer row/request for `s2` proving cross-session isolation. MODELED flush
 * rules mirror `store.ts` `putSession`/`touchSession`/`deleteSession`/
 * `flushDirtySessions` behavior around `readOnly`/`closed`/unloaded modes and
 * the microtask scheduling; production scheduling/persist batching lives in
 * `src/store/coalesce.ts`.
 *
 * State: `hasS1`, `verS1` (1|2; 1 sentinel when absent), `dirtyS1`, `reqS1`,
 * observer row `hasS2/verS2/dirtyS2/reqS2` (must stay constant), `storeMode`
 * (`writable|readonly|closed|unloaded`), `dbVerS1` 0..2, `persisted`,
 * `scheduled`, `flushResult`, `lastOp`, `lastVersion`.
 * Bounds: 2 sessions (`s1` mutable, `s2` fixed), versions 1|2, 4 store modes.
 * Properties: put replaces `s1`, drops its dirty flag, persists only when
 * writable, and leaves `s2`/requests alone; touch marks `s1` dirty and schedules
 * only when not closed, clears dirty when closed; delete clears `s1`, its dirty
 * flag and only its requests; flush clears dirty then persists only when
 * writable (drops otherwise), no-ops when clean; readonly mutators are no-ops.
 * Exclusions: SQL upsert/metaChunk transactions, microtask timing, readLog/
 * pruning/search index, cross-process visibility, stream delta coalescing
 * (covered by `store-delta.tla.ts`).
 */

import type { PendingAttention, Session } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { deleteSessionInMemory, putSessionInMemory, touchSessionInMemory } from '../src/store/sessions.ts';

type Op = 'none' | 'put' | 'touch' | 'delete' | 'flush';
type StoreMode = 'writable' | 'readonly' | 'closed' | 'unloaded';
type FlushResult = 'none' | 'noop' | 'persisted' | 'dropped';

let hasS1 = true;
let verS1: 1 | 2 = 1;
let dirtyS1 = false;
let reqS1 = true;
let hasS2 = true;
let verS2: 1 | 2 = 1;
let dirtyS2 = false;
let reqS2 = true;
let storeMode: StoreMode = 'writable';
let dbVerS1: 0 | 1 | 2 = 0;
let persisted = false;
let scheduled = false;
let flushResult: FlushResult = 'none';
let lastOp: Op = 'none';
let lastVersion: 1 | 2 = 1;

const sessionFor = (id: string, at: 1 | 2): Session =>
  ({
    id,
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/workspace',
    state: 'idle',
    createdAt: 0,
    updatedAt: at,
    lastSeq: 0,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  }) as unknown as Session;

const recordFor = (id: string, sessionId: string): PendingAttention =>
  ({
    request: { id, sessionId, generation: 1 },
    phase: 'pending',
  }) as unknown as PendingAttention;

const mapsFor = () => {
  const sessions = new Map<string, Session>();
  const requests = new Map<string, PendingAttention>();
  const dirtySessions = new Map<string, Session>();
  sessions.set('s2', sessionFor('s2', verS2));
  if (hasS1) sessions.set('s1', sessionFor('s1', verS1));
  if (dirtyS1) dirtySessions.set('s1', sessionFor('s1', verS1));
  if (dirtyS2) dirtySessions.set('s2', sessionFor('s2', verS2));
  requests.set('r2', recordFor('r2', 's2'));
  if (reqS1) requests.set('r1', recordFor('r1', 's1'));
  return { sessions, requests, dirtySessions };
};

const readBack = (maps: {
  sessions: Map<string, Session>;
  requests: Map<string, PendingAttention>;
  dirtySessions: Map<string, Session>;
}): void => {
  hasS1 = maps.sessions.has('s1');
  hasS2 = maps.sessions.has('s2');
  const s1 = maps.sessions.get('s1');
  const s2 = maps.sessions.get('s2');
  verS1 = s1 === undefined ? 1 : (s1.updatedAt as 1 | 2);
  verS2 = s2 === undefined ? 1 : (s2.updatedAt as 1 | 2);
  dirtyS1 = maps.dirtySessions.has('s1');
  dirtyS2 = maps.dirtySessions.has('s2');
  reqS1 = maps.requests.has('r1');
  reqS2 = maps.requests.has('r2');
};

const resetAction = (): void => {
  persisted = false;
  scheduled = false;
  flushResult = 'none';
};

export const setStoreMode = (mode: StoreMode) => {
  resetAction();
  lastOp = 'none';
  storeMode = mode;
};

export const putSession = (at: 1 | 2) => {
  resetAction();
  lastOp = 'put';
  lastVersion = at;
  if (storeMode === 'readonly') return;
  const maps = mapsFor();
  putSessionInMemory(maps, sessionFor('s1', at), (next) => {
    if (storeMode === 'writable' && next.updatedAt === at) persisted = true;
  });
  readBack(maps);
};

export const touchSession = (at: 1 | 2) => {
  resetAction();
  lastOp = 'touch';
  lastVersion = at;
  if (storeMode === 'readonly') return;
  const maps = mapsFor();
  touchSessionInMemory(maps, sessionFor('s1', at), () => {
    if (storeMode !== 'closed') scheduled = true;
  });
  readBack(maps);
  if (storeMode === 'closed') {
    dirtyS1 = false;
    scheduled = false;
  }
};

export const deleteSession = () => {
  resetAction();
  lastOp = 'delete';
  if (storeMode === 'readonly') return;
  const maps = mapsFor();
  deleteSessionInMemory(maps, 's1');
  readBack(maps);
};

export const flushDirty = () => {
  resetAction();
  lastOp = 'flush';
  if (!dirtyS1) {
    flushResult = 'noop';
    return;
  }
  const snap = verS1;
  dirtyS1 = false;
  if (storeMode !== 'writable') {
    flushResult = 'dropped';
    return;
  }
  dbVerS1 = snap;
  flushResult = 'persisted';
};

export const observerRowAndRequestUntouched = () => hasS2 && verS2 === 1 && !dirtyS2 && reqS2;

export const putCoalescingRules = TLA.always(
  (before: { hasS1: boolean; verS1: 1 | 2; dirtyS1: boolean; reqS1: boolean; storeMode: StoreMode }) => {
    if (lastOp !== 'put') return true;
    if (before.storeMode === 'readonly') {
      return (
        !persisted &&
        !scheduled &&
        hasS1 === before.hasS1 &&
        verS1 === before.verS1 &&
        dirtyS1 === before.dirtyS1 &&
        reqS1 === before.reqS1
      );
    }
    if (persisted !== (before.storeMode === 'writable')) return false;
    return hasS1 && verS1 === lastVersion && !dirtyS1 && reqS1 === before.reqS1;
  },
);

export const touchCoalescingRules = TLA.always(
  (before: { hasS1: boolean; verS1: 1 | 2; dirtyS1: boolean; reqS1: boolean; storeMode: StoreMode }) => {
    if (lastOp !== 'touch') return true;
    if (before.storeMode === 'readonly') {
      return (
        !persisted &&
        !scheduled &&
        hasS1 === before.hasS1 &&
        verS1 === before.verS1 &&
        dirtyS1 === before.dirtyS1 &&
        reqS1 === before.reqS1
      );
    }
    if (reqS1 !== before.reqS1) return false;
    const closed = before.storeMode === 'closed';
    return hasS1 && verS1 === lastVersion && dirtyS1 === !closed && scheduled === !closed;
  },
);

export const deleteCoalescingRules = TLA.always(
  (before: { hasS1: boolean; verS1: 1 | 2; dirtyS1: boolean; reqS1: boolean; storeMode: StoreMode }) => {
    if (lastOp !== 'delete') return true;
    if (before.storeMode === 'readonly') {
      return (
        !persisted &&
        !scheduled &&
        hasS1 === before.hasS1 &&
        verS1 === before.verS1 &&
        dirtyS1 === before.dirtyS1 &&
        reqS1 === before.reqS1
      );
    }
    return !hasS1 && verS1 === 1 && !dirtyS1 && !reqS1 && !persisted && !scheduled;
  },
);

export const flushCoalescingRules = TLA.always(
  (before: { dirtyS1: boolean; verS1: 1 | 2; dbVerS1: 0 | 1 | 2; storeMode: StoreMode }) => {
    if (lastOp !== 'flush') return true;
    if (!before.dirtyS1) {
      return flushResult === 'noop' && !dirtyS1 && dbVerS1 === before.dbVerS1;
    }
    if (dirtyS1) return false;
    if (before.storeMode !== 'writable') {
      return flushResult === 'dropped' && dbVerS1 === before.dbVerS1;
    }
    return flushResult === 'persisted' && dbVerS1 === before.verS1;
  },
);
