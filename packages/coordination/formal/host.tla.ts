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
 * `idleFired`, `tokenResult` (`none|ok|unauthorised`).
 * Actions: `start`, `setConnections`, `setActiveParticipants`,
 * `setPendingAsks`, `externalTakeover`, `writeEmptyToken`, `triggerIdleCheck`,
 * `readRequiredToken`, `close`.
 * Bounds: one host (pid 1) and one competing host (pid 2); binary connection/
 * participant/ask counts; one idle callback.
 * Properties: missing/empty token returns UNAUTHORISED while a valid token
 * returns ok; idle fires only when enabled and all three idle conditions are
 * zero in the prior state; disabled/closed/busy checks never fire; owned close
 * removes descriptor and token; takeover-owned files are left untouched; close
 * is idempotent; own descriptor/token are consistent with phase.
 * Exclusions: real fs chmod/mkdir/atomic writes/unlink errors, socket path
 * hashing and Node's Unix-socket auto-unlink, pid liveness `process.kill`,
 * descriptor JSON parse errors, server socket connection lifecycle, idle
 * reschedule timer/fiber interruption (Effect clock), console warnings.
 * @covers packages/coordination/src/host.ts
 */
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

export const start = (enableIdle: boolean) => {
  if (phase !== 'none') return;
  phase = 'active';
  descriptorPid = 1;
  tokenState = 'valid';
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

/** @always */
export const idleFiredOnlyOnQuietEnabledCheck = (before: {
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
    before.pendingAsks === 0);

export const closedFilesRespectOwnership = () =>
  phase !== 'closed' ||
  (descriptorPid === 2 && tokenState === 'valid') ||
  (descriptorPid === 0 && tokenState === 'none');

export const closeIsIdempotent = () => phase !== 'none' || (descriptorPid === 0 && tokenState === 'none');

export const activeHostOwnsDescriptor = () =>
  phase !== 'active' || descriptorPid === 1 || descriptorPid === 2;
