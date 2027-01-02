/**
 * MODELED — mirrors the rotating refresh-family rules in
 * `packages/web/src/server/auth.ts` (`createAuthService`: `login`,
 * `refresh`, `findFamilyByTokenHash`, `pruneExpiredFamilies` expiry branch,
 * `MAX_PREVIOUS_HASHES_PER_FAMILY = 32`) and the persistence validity contract
 * in `packages/web/src/server/auth/store.ts` (`isValidFamilyRecord`,
 * `AuthStatePersistence.save`). `auth.ts` imports `node:crypto` through
 * `auth/crypto.ts` and `store.ts` imports SQLite/platform modules, which
 * TLA-ts cannot load, so the family state machine is replicated here.
 *
 * State: `family` (or Null), `now`, `nextToken`, `rotations`, `steps`,
 * `lastResult`. Token hashes are symbolic serials; the persisted record is
 * derived as `h<serial>` and checked against the mirrored
 * `isValidFamilyRecord` shape.
 * Bounds: time ticks 0..3; refresh TTL 2 ticks / absolute session 3 ticks;
 * previous-hash list capped at 32; at most 3 auth actions and 34 rotations
 * (one macro action may rotate 1/32/33 times); tokens allocated sequentially.
 * No constraints or symmetry reductions.
 * Exclusions: multi-family login (second login while a live family exists),
 * login's `pruneExpiredFamilies` overflow branch (separate
 * `auth-prune.tla.ts`), rate limiter, JWT signing/verification, HTTP/cookie/
 * bearer middleware, scrypt password check, SQL transaction/persist ordering,
 * `logout` (family delete by id/token hash).
 */
import { TLA } from 'tla-ts';
import type { TokenDelivery } from '../src/server/auth/store.ts';

type Time = 0 | 1 | 2 | 3;
type RefreshResult =
  | 'none'
  | 'login_ok'
  | 'refresh_ok'
  | 'reused_revoked'
  | 'expired_revoked'
  | 'invalid_token'
  | 'unknown_token'
  | 'transport_mismatch';
type RotateCount = 1 | 32 | 33;

interface Family {
  transport: TokenDelivery;
  currentToken: number;
  previousTokens: number[];
  createdAt: number;
  absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

const REFRESH_TTL_TICKS = 2;
const MAX_SESSION_TICKS = 3;
const MAX_PREVIOUS_HASHES = 32;
const MAX_ROTATIONS = 34;

let family: Family | null = null;
let now: Time = 0;
let nextToken = 1;
let rotations = 0;
let steps = 0;
let lastResult: RefreshResult = 'none';

export const tick = (next: 1 | 2 | 3) => {
  if (next <= now) return;
  now = next;
  lastResult = 'none';
};

export const login = (delivery: TokenDelivery) => {
  if (steps >= 3) return;
  if (family !== null && now < family.expiresAt && now < family.absoluteExpiresAt) return;
  steps += 1;
  const token = nextToken;
  nextToken += 1;
  const absolute = now + MAX_SESSION_TICKS;
  family = {
    transport: delivery,
    currentToken: token,
    previousTokens: [],
    createdAt: now,
    absoluteExpiresAt: absolute,
    expiresAt: Math.min(now + REFRESH_TTL_TICKS, absolute),
    lastUsedAt: now,
  };
  lastResult = 'login_ok';
};

const rotateOnce = (): void => {
  const current = family as Family;
  const next = nextToken;
  nextToken += 1;
  let previous = [...current.previousTokens, current.currentToken];
  if (previous.length > MAX_PREVIOUS_HASHES) {
    previous = previous.slice(previous.length - MAX_PREVIOUS_HASHES);
  }
  family = {
    ...current,
    currentToken: next,
    previousTokens: previous,
    expiresAt: Math.min(now + REFRESH_TTL_TICKS, current.absoluteExpiresAt),
    lastUsedAt: now,
  };
  rotations += 1;
};

const refreshWith = (
  kind: 'current' | 'previous' | 'unknown' | 'malformed',
  delivery: TokenDelivery,
): void => {
  if (steps >= 3 || rotations >= MAX_ROTATIONS) return;
  steps += 1;
  if (kind === 'malformed') {
    lastResult = 'invalid_token';
    return;
  }
  if (family === null) {
    lastResult = 'unknown_token';
    return;
  }
  let tokenValue = -1;
  if (kind === 'current') tokenValue = family.currentToken;
  else if (kind === 'previous' && family.previousTokens.length > 0) {
    tokenValue = family.previousTokens[family.previousTokens.length - 1] as number;
  }
  if (tokenValue === family.currentToken) {
    // current token: transport and expiry checks precede rotation.
  } else if (kind !== 'unknown' && family.previousTokens.includes(tokenValue)) {
    family = null;
    lastResult = 'reused_revoked';
    return;
  } else {
    lastResult = 'unknown_token';
    return;
  }
  if (family.transport !== delivery) {
    lastResult = 'transport_mismatch';
    return;
  }
  if (now >= family.expiresAt || now >= family.absoluteExpiresAt) {
    family = null;
    lastResult = 'expired_revoked';
    return;
  }
  rotateOnce();
  lastResult = 'refresh_ok';
};

export const refreshCurrent = (delivery: TokenDelivery) => {
  refreshWith('current', delivery);
};

export const refreshPrevious = (delivery: TokenDelivery) => {
  refreshWith('previous', delivery);
};

export const refreshUnknown = () => {
  refreshWith('unknown', 'cookie');
};

export const refreshMalformed = () => {
  refreshWith('malformed', 'cookie');
};

export const rotateMany = (count: RotateCount) => {
  if (steps >= 3 || family === null || rotations + count > MAX_ROTATIONS) return;
  if (now >= family.expiresAt || now >= family.absoluteExpiresAt) {
    steps += 1;
    family = null;
    lastResult = 'expired_revoked';
    return;
  }
  steps += 1;
  let i = 0;
  while (i < count) {
    rotateOnce();
    i += 1;
  }
  lastResult = 'refresh_ok';
};

const sameFamily = (a: Family | null, b: Family | null): boolean => {
  if (a === null || b === null) return a === null && b === null;
  if (
    a.transport !== b.transport ||
    a.currentToken !== b.currentToken ||
    a.createdAt !== b.createdAt ||
    a.absoluteExpiresAt !== b.absoluteExpiresAt ||
    a.expiresAt !== b.expiresAt ||
    a.lastUsedAt !== b.lastUsedAt ||
    a.previousTokens.length !== b.previousTokens.length
  ) {
    return false;
  }
  for (let i = 0; i < a.previousTokens.length; i += 1) {
    if (a.previousTokens[i] !== b.previousTokens[i]) return false;
  }
  return true;
};

export const rejectedRefreshLeavesFamilyUnchanged = TLA.always((before: Time) => {
  const prev = before as never as {
    family: Family | null;
    nextToken: number;
    rotations: number;
  };
  if (
    lastResult !== 'invalid_token' &&
    lastResult !== 'unknown_token' &&
    lastResult !== 'transport_mismatch'
  ) {
    return true;
  }
  return sameFamily(prev.family, family) && prev.nextToken === nextToken && prev.rotations === rotations;
});

export const loginCreatesConsistentFamily = () =>
  lastResult !== 'login_ok' ||
  (family !== null &&
    family.previousTokens.length === 0 &&
    family.absoluteExpiresAt === now + MAX_SESSION_TICKS &&
    family.expiresAt === Math.min(now + REFRESH_TTL_TICKS, family.absoluteExpiresAt) &&
    family.createdAt === now &&
    family.lastUsedAt === now &&
    family.currentToken > 0);

export const refreshRotationShape = () =>
  lastResult !== 'refresh_ok' ||
  (family !== null &&
    family.previousTokens.length > 0 &&
    family.previousTokens.length <= MAX_PREVIOUS_HASHES &&
    !family.previousTokens.includes(family.currentToken) &&
    family.expiresAt === Math.min(now + REFRESH_TTL_TICKS, family.absoluteExpiresAt) &&
    family.lastUsedAt === now &&
    family.currentToken > 0);

export const reuseAndExpiryRevokeWholeFamily = () =>
  (lastResult !== 'reused_revoked' && lastResult !== 'expired_revoked') || family === null;

export const previousHashesStayUniqueAndBounded = () => {
  if (family === null) return true;
  if (family.previousTokens.length > MAX_PREVIOUS_HASHES) return false;
  const seen: number[] = [];
  for (const token of family.previousTokens) {
    if (seen.includes(token)) return false;
    if (token === family.currentToken) return false;
    seen.push(token);
  }
  return true;
};

export const expiryNeverExceedsAbsolute = () =>
  family === null || family.expiresAt <= family.absoluteExpiresAt;

export const tokenAllocationStaysBounded = () => nextToken <= MAX_ROTATIONS + 2 && rotations <= MAX_ROTATIONS;

export const persistedFamilyShapeIsValid = () => {
  if (family === null) return true;
  const record = {
    id: 'f1',
    transport: family.transport,
    currentTokenHash: `h${family.currentToken}`,
    previousTokenHashes: family.previousTokens.map((token) => `h${token}`),
    createdAt: family.createdAt,
    absoluteExpiresAt: family.absoluteExpiresAt,
    expiresAt: family.expiresAt,
    lastUsedAt: family.lastUsedAt,
  };
  return (
    typeof record.id === 'string' &&
    (record.transport === 'cookie' || record.transport === 'json') &&
    typeof record.currentTokenHash === 'string' &&
    Array.isArray(record.previousTokenHashes) &&
    record.previousTokenHashes.every((entry) => typeof entry === 'string') &&
    typeof record.createdAt === 'number' &&
    typeof record.absoluteExpiresAt === 'number' &&
    typeof record.expiresAt === 'number' &&
    typeof record.lastUsedAt === 'number'
  );
};
