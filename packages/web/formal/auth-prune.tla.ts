/**
 * MODELED — mirrors the refresh-family pruning rules in
 * `packages/web/src/server/auth.ts` (`createAuthService`):
 *   - `pruneExpiredFamilies(now)`: delete every family with
 *     `expiresAt <= now || absoluteExpiresAt <= now`, then while
 *     `families.size > MAX_ACTIVE_FAMILIES (100)` delete the oldest
 *     `lastUsedAt` (sort ascending, first; stable Map insertion order)
 *   - startup filter: `family.expiresAt > nowInit && family.absoluteExpiresAt >
 *     nowInit` (no MAX_ACTIVE_FAMILIES cap during load)
 *   - `login` calls `pruneExpiredFamilies` then inserts the new family, so the
 *     size can momentarily be 101 after a login and is <= 100 only after the
 *     next prune
 * `auth.ts` imports `node:crypto` and SQLite/platform through auth modules,
 * which TLA-ts cannot load, so the Map transitions are replicated here.
 *
 * State: `families` (ids + timestamps), `fixture`, `lastOp`, `lastNow`,
 * `steps`, `nextId`.
 * Bounds: 6 fixtures of at most 102 families (ids 0..101); time ticks 0..3;
 * at most one prune/login after seeding or startup load (time nondecreasing);
 * new login ids start at 200.
 * No constraints or symmetry reductions.
 * Exclusions: persistence write order, transport/token fields (rotation model
 * `auth-rotation.tla.ts`), `lastUsedAt` ties beyond stable insertion order in
 * the fixtures (all removable-cap fixtures have distinct lastUsedAt), sequential
 * re-prune/login after a login, rate limiter, actual `Date.now()`.
 */
type Time = 0 | 1 | 2 | 3;
type Fixture =
  | 'mixed_expiry'
  | 'cap_101_unexpired'
  | 'cap_102_with_expired_newest'
  | 'all_expired'
  | 'persisted_101_over_cap'
  | 'cap_100_exact';
type PruneOp = 'none' | 'seeded' | 'pruned' | 'loaded' | 'login_added';

interface FamilyRow {
  id: number;
  lastUsedAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
}

const REFRESH_TTL_TICKS = 2;
const ABSOLUTE_TICKS = 3;
const MAX_ACTIVE_FAMILIES = 100;

let families: FamilyRow[] = [];
let fixture: Fixture | 'none' = 'none';
let lastOp: PruneOp = 'none';
let lastNow = -1;
let steps = 0;
let nextId = 200;

const familyRow = (
  id: number,
  lastUsedAt: number,
  expiresAt: number,
  absoluteExpiresAt: number,
): FamilyRow => ({
  id,
  lastUsedAt,
  expiresAt,
  absoluteExpiresAt,
});

const fixtureFamilies = (which: Fixture): FamilyRow[] => {
  if (which === 'mixed_expiry') {
    return [
      familyRow(0, 1, 0, 3),
      familyRow(1, 2, 3, 1),
      familyRow(2, 1, 3, 3),
      familyRow(3, 0, 2, 3),
      familyRow(4, 2, 1, 3),
    ];
  }
  if (which === 'all_expired') {
    return [familyRow(0, 1, 3, 0), familyRow(1, 2, 0, 3), familyRow(2, 0, 0, 0)];
  }
  if (which === 'cap_100_exact') {
    const out: FamilyRow[] = [];
    let i = 0;
    while (i < 100) {
      out.push(familyRow(i, i, 3, 3));
      i += 1;
    }
    return out;
  }
  if (which === 'cap_101_unexpired' || which === 'persisted_101_over_cap') {
    const out: FamilyRow[] = [];
    let i = 0;
    while (i < 101) {
      out.push(familyRow(i, i, 3, 3));
      i += 1;
    }
    return out;
  }
  const out: FamilyRow[] = [];
  let i = 0;
  while (i < 101) {
    out.push(familyRow(i, i, 3, 3));
    i += 1;
  }
  out.push(familyRow(101, 999, 0, 3));
  return out;
};

export const seed = (which: Fixture) => {
  if (lastOp !== 'none') return;
  fixture = which;
  families = fixtureFamilies(which);
  lastOp = 'seeded';
  lastNow = -1;
};

const expiredAt = (row: FamilyRow, at: number): boolean => row.expiresAt <= at || row.absoluteExpiresAt <= at;

const expirySurvivors = (rows: FamilyRow[], at: number): FamilyRow[] => {
  const out: FamilyRow[] = [];
  for (const row of rows) {
    if (!expiredAt(row, at)) out.push(row);
  }
  return out;
};

const capSurvivors = (rows: FamilyRow[]): FamilyRow[] => {
  let current = [...rows];
  while (current.length > MAX_ACTIVE_FAMILIES) {
    let oldestIndex = 0;
    let oldest = current[0];
    for (let i = 1; i < current.length; i += 1) {
      const row = current[i];
      if (row !== undefined && oldest !== undefined && row.lastUsedAt < oldest.lastUsedAt) {
        oldest = row;
        oldestIndex = i;
      }
    }
    current = current.filter((_, index) => index !== oldestIndex);
  }
  return current;
};

const pruneRows = (rows: FamilyRow[], at: number): FamilyRow[] => capSurvivors(expirySurvivors(rows, at));

export const prune = (at: Time) => {
  if (lastOp !== 'seeded' && lastOp !== 'loaded') return;
  if (steps >= 2 || at < lastNow) return;
  steps += 1;
  families = pruneRows(families, at);
  lastOp = 'pruned';
  lastNow = at;
};

export const loadPersisted = (at: Time) => {
  if (lastOp === 'none' || steps !== 0) return;
  steps += 1;
  families = expirySurvivors(families, at);
  lastOp = 'loaded';
  lastNow = at;
};

export const login = (at: Time) => {
  if (lastOp !== 'seeded' && lastOp !== 'loaded') return;
  if (steps >= 2 || at < lastNow) return;
  steps += 1;
  families = pruneRows(families, at);
  const id = nextId;
  nextId += 1;
  families = [
    ...families,
    familyRow(id, at, Math.min(at + REFRESH_TTL_TICKS, at + ABSOLUTE_TICKS), at + ABSOLUTE_TICKS),
  ];
  lastOp = 'login_added';
  lastNow = at;
};

const sameRows = (a: FamilyRow[], b: FamilyRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.lastUsedAt !== right.lastUsedAt ||
      left.expiresAt !== right.expiresAt ||
      left.absoluteExpiresAt !== right.absoluteExpiresAt
    ) {
      return false;
    }
  }
  return true;
};

const idsMatch = (rows: FamilyRow[], expected: FamilyRow[]): boolean => {
  if (rows.length !== expected.length) return false;
  for (let i = 0; i < rows.length; i += 1) {
    const left = rows[i];
    const right = expected[i];
    if (left === undefined || right === undefined || left.id !== right.id) return false;
  }
  return true;
};

export const familyIdsStayUnique = () => {
  const seen: number[] = [];
  for (const row of families) {
    if (seen.includes(row.id)) return false;
    seen.push(row.id);
  }
  return true;
};

export const noExpiredFamiliesRemainAfterPruneLoadOrLogin = () => {
  if (lastOp !== 'pruned' && lastOp !== 'loaded' && lastOp !== 'login_added') return true;
  for (const row of families) {
    if (expiredAt(row, lastNow)) return false;
  }
  return true;
};

export const pruneMatchesExpiryAndCapRule = () => {
  if (lastOp !== 'pruned' || fixture === 'none') return true;
  const expected = pruneRows(fixtureFamilies(fixture), lastNow);
  return sameRows(families, expected);
};

export const loadMatchesExpiryFilterWithoutCap = () => {
  if (lastOp !== 'loaded' || fixture === 'none') return true;
  const expected = expirySurvivors(fixtureFamilies(fixture), lastNow);
  return sameRows(families, expected);
};

export const loginPrunesThenAppendsNewFamily = () => {
  if (lastOp !== 'login_added' || fixture === 'none') return true;
  const pruned = pruneRows(fixtureFamilies(fixture), lastNow);
  if (families.length !== pruned.length + 1) return false;
  const existing = families.slice(0, pruned.length);
  if (!sameRows(existing, pruned)) return false;
  const added = families[families.length - 1];
  return (
    added !== undefined &&
    added.id === nextId - 1 &&
    added.lastUsedAt === lastNow &&
    added.expiresAt === Math.min(lastNow + REFRESH_TTL_TICKS, lastNow + ABSOLUTE_TICKS) &&
    added.absoluteExpiresAt === lastNow + ABSOLUTE_TICKS
  );
};

export const capIsEnforcedByPruneNotLoad = () => {
  if (lastOp === 'pruned') return families.length <= MAX_ACTIVE_FAMILIES;
  if (lastOp === 'login_added') return families.length <= MAX_ACTIVE_FAMILIES + 1;
  if (lastOp === 'loaded' && fixture === 'persisted_101_over_cap') {
    return families.length === expirySurvivors(fixtureFamilies(fixture), lastNow).length;
  }
  return true;
};

export const loginAfterCapYieldsOneHundredOne = () => {
  if (lastOp !== 'login_added' || fixture === 'none') return true;
  const pruned = pruneRows(fixtureFamilies(fixture), lastNow);
  if (pruned.length === MAX_ACTIVE_FAMILIES) return families.length === MAX_ACTIVE_FAMILIES + 1;
  return true;
};

export const seededFixtureIsCopied = () => {
  if (lastOp !== 'seeded' || fixture === 'none') return true;
  return idsMatch(families, fixtureFamilies(fixture));
};
