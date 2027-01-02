/**
 * MODELED — mirrors `packages/runtime/src/sessions/session/handles.ts`
 * (`createHandlePool`: `open` in-flight dedupe, `sweepExpired` idle TTL,
 * `evictOverflow` LRU on `maxOpenHandles`, pinned handles, `get`/`ensure`/
 * `applyLive` touch, `close`) plus a DIRECT check of `mcp-surface.ts` for the
 * `launchFor`/`effectiveLaunch` host MCP merge. Direct import of `handles.ts`
 * is blocked: `handles.ts` imports `effect`, whose bundle exceeds TLA-ts's
 * program-size limit (and Effect `FiberMap`/`Scope` cannot be run by TLA-ts).
 *
 * State: `clock` 0..1, `handles` (`{session, lastUsedAt}` for `s1|s2|s3`),
 * `pinned` (at most one pinned session), `inFlight` (single-session open
 * dedupe), and last-action records.
 * Bounds: 3 sessions; `maxOpenHandles = 2`; `idleHandleTtlMs = 1`; clock 0..1
 * (monotonic); at most one pinned session; at most one open in flight; open
 * only for a session without a handle.
 * Properties: `open` sweeps exactly expired unpinned handles, then evicts the
 * LRU unpinned non-target until the cap fits (and may exceed it only when every
 * remaining handle is pinned), then appends the new entry; pinned handles never
 * disappear on an open; a concurrent open dedupes with no second handle/call;
 * touch refreshes only an existing entry; close removes only its target;
 * timestamps stay within the clock; `effectiveLaunchMcpSurfaceContract`
 * directly verifies host MCP capability gating, reserved-name override,
 * dedupe/idempotence, env-preserving launch specs, and persisted non-mutation.
 * Exclusions: concurrent opens for different sessions, cancellation of an
 * in-flight open, field syncing (`model`/`mode`/`effort`), grace-close timers,
 * actual adapter processes.
 */

import type { McpServerSpec } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { HOST_MCP_SERVER_NAME, mergeSessionMcpServers } from '../src/sessions/session/mcp-surface.ts';

type SessionId = 's1' | 's2' | 's3';
type Time = 0 | 1;
type HandleEntry = { session: SessionId; lastUsedAt: Time };
type ActionKind = 'none' | 'open' | 'dedupe' | 'touch' | 'close';

const MAX_OPEN = 2;
const IDLE_TTL = 1;

let clock: Time = 0;
let handles: HandleEntry[] = [];
let pinned: SessionId | 'none' = 'none';
let inFlight: SessionId | 'none' = 'none';
let lastAction: ActionKind = 'none';
let lastSession: SessionId | 'none' = 'none';

const isPinned = (session: SessionId): boolean => pinned === session;

const findHandle = (session: SessionId | 'none'): HandleEntry | undefined => {
  if (session === 'none') return undefined;
  for (const entry of handles) {
    if (entry.session === session) return entry;
  }
  return undefined;
};

const sameEntry = (a: HandleEntry, b: HandleEntry): boolean =>
  a.session === b.session && a.lastUsedAt === b.lastUsedAt;

const samePool = (a: HandleEntry[], b: HandleEntry[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !sameEntry(left, right)) return false;
  }
  return true;
};

const sourceOpenResult = (before: HandleEntry[], session: SessionId, at: Time): HandleEntry[] => {
  let next: HandleEntry[] = [];
  for (const entry of before) {
    const expired = at - entry.lastUsedAt >= IDLE_TTL && !isPinned(entry.session);
    if (!expired) next = [...next, entry];
  }
  for (let step = 0; step < 3; step += 1) {
    if (next.length >= MAX_OPEN) {
      let lru: HandleEntry | undefined;
      for (const entry of next) {
        if (entry.session === session || isPinned(entry.session)) continue;
        if (lru === undefined || entry.lastUsedAt < lru.lastUsedAt) lru = entry;
      }
      if (lru !== undefined) {
        const lruSession = lru.session;
        next = next.filter((entry) => entry.session !== lruSession);
      }
    }
  }
  return [...next, { session, lastUsedAt: at }];
};

const clearActionRecord = (): void => {
  lastAction = 'none';
  lastSession = 'none';
};

export const advanceClock = (next: Time) => {
  if (next < clock) return;
  clearActionRecord();
  clock = next;
};

export const setPin = (session: SessionId | 'none') => {
  clearActionRecord();
  pinned = session;
};

export const beginOpen = (session: SessionId) => {
  if (inFlight !== 'none' || findHandle(session) !== undefined) return;
  clearActionRecord();
  inFlight = session;
};

export const joinInFlightOpen = (session: SessionId) => {
  if (inFlight !== session) return;
  clearActionRecord();
  lastAction = 'dedupe';
  lastSession = session;
};

export const finishOpen = () => {
  if (inFlight === 'none') return;
  const session = inFlight;
  clearActionRecord();
  let next: HandleEntry[] = [];
  for (const entry of handles) {
    const expired = clock - entry.lastUsedAt >= IDLE_TTL && !isPinned(entry.session);
    if (!expired) next = [...next, entry];
  }
  for (let step = 0; step < 3; step += 1) {
    if (next.length >= MAX_OPEN) {
      let lru: HandleEntry | undefined;
      for (const entry of next) {
        if (entry.session === session || isPinned(entry.session)) continue;
        if (lru === undefined || entry.lastUsedAt < lru.lastUsedAt) lru = entry;
      }
      if (lru !== undefined) {
        const lruSession = lru.session;
        next = next.filter((entry) => entry.session !== lruSession);
      }
    }
  }
  handles = [...next, { session, lastUsedAt: clock }];
  inFlight = 'none';
  lastAction = 'open';
  lastSession = session;
};

export const touchHandle = (session: SessionId) => {
  const entry = findHandle(session);
  clearActionRecord();
  if (entry === undefined) {
    lastAction = 'none';
    return;
  }
  handles = handles.map((item) =>
    item.session === session ? { session: item.session, lastUsedAt: clock } : item,
  );
  lastAction = 'touch';
  lastSession = session;
};

export const closeHandle = (session: SessionId) => {
  if (findHandle(session) === undefined) return;
  clearActionRecord();
  handles = handles.filter((entry) => entry.session !== session);
  lastAction = 'close';
  lastSession = session;
};

export const handleCountBound = () => handles.length <= 3;

export const timestampsWithinClock = () => {
  for (const entry of handles) {
    if (entry.lastUsedAt > clock) return false;
  }
  return true;
};

export const openMatchesSourceSweepThenLru = TLA.always((before: { handles: HandleEntry[] }) => {
  if (lastAction !== 'open' || lastSession === 'none') return true;
  const expected = sourceOpenResult(before.handles, lastSession, clock);
  return samePool(handles, expected);
});

export const openNeverDropsPinnedHandles = TLA.always((before: { handles: HandleEntry[] }) => {
  if (lastAction !== 'open') return true;
  for (const entry of before.handles) {
    if (!isPinned(entry.session)) continue;
    if (findHandle(entry.session) === undefined) return false;
  }
  return true;
});

export const pinnedHandlesNeverExpiredByOpen = () => {
  if (lastAction !== 'open') return true;
  for (const entry of handles) {
    if (isPinned(entry.session)) continue;
    if (clock - entry.lastUsedAt >= IDLE_TTL) return false;
  }
  return true;
};

export const openCapExceededOnlyWhenRestPinned = () => {
  if (lastAction !== 'open' || lastSession === 'none') return true;
  if (handles.length <= MAX_OPEN) return true;
  for (const entry of handles) {
    if (entry.session === lastSession) continue;
    if (!isPinned(entry.session)) return false;
  }
  return true;
};

export const dedupeOpenLeavesPoolAndInFlightAlone = TLA.always(
  (before: { handles: HandleEntry[]; inFlight: SessionId | 'none' }) => {
    if (lastAction !== 'dedupe') return true;
    return samePool(handles, before.handles) && inFlight === before.inFlight && inFlight !== 'none';
  },
);

export const touchRefreshesOnlyExistingEntry = TLA.always((before: { handles: HandleEntry[] }) => {
  if (lastAction !== 'touch' || lastSession === 'none') return true;
  const had = before.handles.some((entry) => entry.session === lastSession);
  if (!had) return samePool(handles, before.handles);
  const touched = findHandle(lastSession);
  if (touched === undefined || touched.lastUsedAt !== clock) return false;
  if (handles.length !== before.handles.length) return false;
  for (const entry of before.handles) {
    const now = findHandle(entry.session);
    if (now === undefined) return false;
    if (entry.session === lastSession) continue;
    if (!sameEntry(entry, now)) return false;
  }
  return true;
});

export const closeRemovesOnlyTarget = TLA.always((before: { handles: HandleEntry[] }) => {
  if (lastAction !== 'close' || lastSession === 'none') return true;
  const expected = before.handles.filter((entry) => entry.session !== lastSession);
  return samePool(handles, expected);
});

export const openActionClearsInFlight = () => lastAction !== 'open' || inFlight === 'none';

/**
 * DIRECT — checks the pure MCP merge `launchFor`/`effectiveLaunch` applies:
 * host specs are capability-gated, reserved `dirijen` wins over persisted,
 * persisted specs stay unmodified when unsupported, duplicates dedupe, and a
 * second merge is stable. Host launch specs keep their in-memory env.
 */
export const effectiveLaunchMcpSurfaceContract = () => {
  const persisted: McpServerSpec[] = [
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/opt/user/dirijen',
      args: ['mcp', '--user'],
    },
    { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
  ];
  const host: McpServerSpec[] = [
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/opt/host/dirijen',
      args: ['mcp'],
      env: [{ name: 'DIRIJEN_MCP_TOKEN', value: 'SYNTHETIC_LAUNCH_SECRET' }],
    },
    { name: 'gamma', transport: 'stdio', command: '/opt/host/gamma' },
  ];
  const persistedJson = JSON.stringify(persisted);
  const supportedAdapter = {
    capabilities: { streaming: true, resume: false, mcp: true, images: false },
  };
  const unsupportedAdapter = {
    capabilities: { streaming: true, resume: false, mcp: false, images: false },
  };
  const supported = mergeSessionMcpServers({
    adapter: supportedAdapter,
    persisted,
    host,
  });
  const unsupported = mergeSessionMcpServers({
    adapter: unsupportedAdapter,
    persisted,
    host,
  });
  const repeated = mergeSessionMcpServers({
    adapter: supportedAdapter,
    persisted: supported.servers,
    host,
  });
  return (
    supported.hostSupported === true &&
    supported.omittedUnsupportedHost === false &&
    supported.hostApplied.length === 2 &&
    supported.servers.map((spec) => spec.name).join(',') === 'dirijen,alpha,gamma' &&
    supported.servers[0] === host[0] &&
    JSON.stringify(supported.servers[0]?.env ?? []) ===
      JSON.stringify([{ name: 'DIRIJEN_MCP_TOKEN', value: 'SYNTHETIC_LAUNCH_SECRET' }]) &&
    supported.servers[1] === persisted[1] &&
    unsupported.hostSupported === false &&
    unsupported.omittedUnsupportedHost === true &&
    unsupported.hostApplied.length === 0 &&
    unsupported.servers.map((spec) => spec.name).join(',') === 'dirijen,alpha' &&
    unsupported.servers[0] === persisted[0] &&
    JSON.stringify(unsupported.servers).includes('SYNTHETIC_LAUNCH_SECRET') === false &&
    JSON.stringify(repeated.servers) === JSON.stringify(supported.servers) &&
    JSON.stringify(persisted) === persistedJson
  );
};
