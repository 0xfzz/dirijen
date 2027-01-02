/**
 * MODELED — mirrors the single-writer host file lifecycle and idle shutdown
 * rules in `packages/coordination/src/host.ts` (`startCoordHost`,
 * `readCoordHostDescriptor`/`readCoordToken`, `requireCoordToken`, and
 * `close`): owned descriptor/token files are 0600 (mode writes excluded), start
 * writes token then descriptor, token reads trim and treat empty as absent,
 * `requireCoordToken` throws `UNAUTHORISED` when absent/empty, idle checks
 * call `onIdle` only when there are zero broker connections, zero active
 * session-backed participants, and zero pending asks (and idle TTL/enable is
 * set), and a host only unlinks files it owns (descriptor pid equals its pid).
 * Descriptor validation is verified DIRECTLY in `host-descriptor.tla.ts`.
 * Direct import is blocked: `host.ts` imports `node:crypto` (also `node:os`,
 * `node:path`, `@dirijen/platform`, `@dirijen/platform/fs` and `effect`).
 *
 * State: `phase` (`none|active|closed`), `descriptorPid` (0 absent, 1 own,
 * 2 other host), `tokenState` (`none|empty|valid`), `idleEnabled`,
 * `connections` 0..1, `activeParticipants` 0..1, `pendingAsks` 0..1,
 * `idleFired`, `tokenResult` (`none|ok|unauthorised`), `requesterMode`
 * (`web|daemon`), `lockState` (`none|own|foreign_live|foreign_dead|corrupt`),
 * `startOutcome` (`none|started|recovered|reuse_existing|stop_existing`).
 * Actions: `configureRequesterMode`, `seedLiveLock`, `seedDeadLock`,
 * `seedCorruptLock`, `start`, `setConnections`, `setActiveParticipants`,
 * `setPendingAsks`, `externalTakeover`, `writeEmptyToken`, `triggerIdleCheck`,
 * `readRequiredToken`, `close`.
 * Bounds: one host (pid 1) and one competing host (pid 2); binary connection/
 * participant/ask counts; one idle callback; binary requester mode and five
 * lock states.
 * Properties: missing/empty token returns UNAUTHORISED while a valid token
 * returns ok; idle fires only when enabled and all three idle conditions are
 * zero in the prior state; disabled/closed/busy checks never fire; owned close
 * removes descriptor and token; takeover-owned files are left untouched; close
 * is idempotent; own descriptor/token are consistent with phase; a live lock
 * or live descriptor is never clobbered (daemon reuses, web fails closed);
 * stale/corrupt locks recover to own-lock active host; active host owns lock;
 * close releases the lock.
 * Exclusions: real fs chmod/mkdir/atomic writes/unlink errors, socket path
 * hashing and Node's Unix-socket auto-unlink, pid liveness `process.kill`,
 * descriptor JSON parse errors, server socket connection lifecycle, ping
 * RPC transport timing, lock wait/retry timers, idle reschedule timer/fiber
 * interruption (Effect clock), console warnings.
 * @covers packages/coordination/src/host.ts
 */
import { TLA } from 'tla-ts';

type Phase = 'none' | 'active' | 'closed';
type TokenState = 'none' | 'empty' | 'valid';
type TokenResult = 'none' | 'ok' | 'unauthorised';

let phase: Phase = 'none';
let descriptorPid: 0 | 1 | 2 = 0;
let tokenState: TokenState = 'none';
let idleEnabled = false;
let connections: 0 | 1 = 0;
let activeParticipants: 0 | 1 = 0;
let pendingAsks: 0 | 1 = 0;
let idleFired = false;
let tokenResult: TokenResult = 'none';
let requesterMode: 'web' | 'daemon' = 'daemon';
let lockState: 'none' | 'own' | 'foreign_live' | 'foreign_dead' | 'corrupt' = 'none';
let startOutcome: 'none' | 'started' | 'recovered' | 'reuse_existing' | 'stop_existing' = 'none';

export const configureRequesterMode = (mode: 'web' | 'daemon') => {
  if (phase !== 'none' || lockState !== 'none' || startOutcome !== 'none') return;
  requesterMode = mode;
};

export const seedLiveLock = () => {
  if (phase !== 'none' || lockState !== 'none' || startOutcome !== 'none') return;
  lockState = 'foreign_live';
  descriptorPid = 2;
  tokenState = 'valid';
  tokenResult = 'none';
};

export const seedDeadLock = () => {
  if (phase !== 'none' || lockState !== 'none' || startOutcome !== 'none') return;
  lockState = 'foreign_dead';
  descriptorPid = 2;
  tokenState = 'valid';
  tokenResult = 'none';
};

export const seedCorruptLock = () => {
  if (phase !== 'none' || lockState !== 'none' || startOutcome !== 'none') return;
  lockState = 'corrupt';
  descriptorPid = 0;
  tokenState = 'none';
  tokenResult = 'none';
};

export const start = (enableIdle: boolean) => {
  if (phase !== 'none' || startOutcome !== 'none') return;
  if (lockState === 'foreign_live' || (lockState === 'none' && descriptorPid === 2)) {
    if (requesterMode === 'daemon') {
      startOutcome = 'reuse_existing';
    } else {
      startOutcome = 'stop_existing';
    }
    return;
  }
  const recovered = lockState === 'foreign_dead' || lockState === 'corrupt';
  lockState = 'own';
  phase = 'active';
  descriptorPid = 1;
  tokenState = 'valid';
  startOutcome = recovered ? 'recovered' : 'started';
  idleEnabled = enableIdle;
  connections = 0;
  activeParticipants = 0;
  pendingAsks = 0;
  idleFired = false;
  tokenResult = 'none';
};

export const setConnections = (value: 0 | 1) => {
  if (phase !== 'active') return;
  connections = value;
};

export const setActiveParticipants = (value: 0 | 1) => {
  if (phase !== 'active') return;
  activeParticipants = value;
};

export const setPendingAsks = (value: 0 | 1) => {
  if (phase !== 'active') return;
  pendingAsks = value;
};

export const externalTakeover = () => {
  if (phase !== 'active') return;
  descriptorPid = 2;
  tokenState = 'valid';
  tokenResult = 'none';
};

export const writeEmptyToken = () => {
  if (phase !== 'active' || descriptorPid !== 1) return;
  tokenState = 'empty';
  tokenResult = 'none';
};

export const triggerIdleCheck = () => {
  if (phase !== 'active' || !idleEnabled || idleFired) return;
  if (connections === 0 && activeParticipants === 0 && pendingAsks === 0) {
    idleFired = true;
  }
};

export const readRequiredToken = () => {
  if (tokenState === 'valid') {
    tokenResult = 'ok';
    return;
  }
  tokenResult = 'unauthorised';
};

export const close = () => {
  if (phase !== 'active') return;
  phase = 'closed';
  startOutcome = 'none';
  if (lockState === 'own') lockState = 'none';
  const owned = descriptorPid === 1;
  if (owned) {
    descriptorPid = 0;
    tokenState = 'none';
    tokenResult = 'none';
  }
};

export const tokenReadingRulesHold = () =>
  tokenResult === 'none' ||
  (tokenResult === 'ok' && tokenState === 'valid') ||
  (tokenResult === 'unauthorised' && tokenState !== 'valid');

export const idleNeverFiresWhenDisabled = () => !idleFired || idleEnabled;

export const idleFiredOnlyOnQuietEnabledCheck = TLA.always(
  (before: {
    idleFired: boolean;
    idleEnabled: boolean;
    connections: 0 | 1;
    activeParticipants: 0 | 1;
    pendingAsks: 0 | 1;
    phase: Phase;
  }) =>
    !idleFired ||
    before.idleFired ||
    (before.phase === 'active' &&
      before.idleEnabled &&
      before.connections === 0 &&
      before.activeParticipants === 0 &&
      before.pendingAsks === 0),
);

export const closedFilesRespectOwnership = () =>
  phase !== 'closed' ||
  (descriptorPid === 2 && tokenState === 'valid') ||
  (descriptorPid === 0 && tokenState === 'none');

export const closeIsIdempotent = () =>
  phase !== 'none' ||
  lockState === 'foreign_live' ||
  lockState === 'foreign_dead' ||
  (descriptorPid === 0 && tokenState === 'none');

export const activeHostOwnsDescriptor = () =>
  phase !== 'active' || descriptorPid === 1 || descriptorPid === 2;

export const activeHostOwnsLock = () => phase !== 'active' || lockState === 'own';

export const closeReleasesOwnLock = () => phase !== 'closed' || lockState === 'none';

export const liveLockNeverClobbered = () =>
  lockState !== 'foreign_live' || (phase === 'none' && descriptorPid === 2 && tokenState === 'valid');

export const liveLockConflictMatchesMode = TLA.always(
  (before: { lockState: 'none' | 'own' | 'foreign_live' | 'foreign_dead' | 'corrupt' }) => {
    if (before.lockState !== 'foreign_live') return true;
    if (startOutcome === 'none') return true;
    if (requesterMode === 'daemon') return startOutcome === 'reuse_existing';
    return startOutcome === 'stop_existing';
  },
);

export const staleLockRecoversToOwnedHost = TLA.always(
  (before: { lockState: 'none' | 'own' | 'foreign_live' | 'foreign_dead' | 'corrupt' }) => {
    if (startOutcome !== 'recovered') return true;
    if (before.lockState === 'foreign_dead' || before.lockState === 'corrupt') {
      return phase === 'active' && lockState === 'own' && descriptorPid === 1 && tokenState === 'valid';
    }
    return true;
  },
);

export const webNeverStartsAgainstLiveLock = () => !(lockState === 'foreign_live' && phase === 'active');

export const conflictOutcomePolicyMatchesMode = () =>
  startOutcome === 'none' ||
  startOutcome === 'started' ||
  startOutcome === 'recovered' ||
  (startOutcome === 'reuse_existing'
    ? requesterMode === 'daemon' && phase === 'none' && lockState === 'foreign_live'
    : requesterMode === 'web' && phase === 'none' && lockState === 'foreign_live');

export const recoveredHostIsOwned = () =>
  startOutcome !== 'recovered' || (phase === 'active' && lockState === 'own');
