/**
 * MODELED — mirrors `packages/runtime/src/store/lock.ts` (`createStateLock`:
 * `acquire`, `release`; two-attempt stale-lock takeover, same-owner registry
 * check, live foreign holder refusal). Direct import is blocked: `lock.ts`
 * imports `@dirijen/platform`, whose fs module loads `node:readline` (not
 * supported by TLA-ts), so the filesystem/process registry is modeled.
 *
 * State: `lock` (`absent|own|foreign_alive|foreign_dead|torn`), `held` (the
 * process lock registry), `locked` (this StateLock's flag), `contending`
 * (`createExclusive` always fails, as in the store contention test),
 * `result` (`idle|ok|locked`), `lastOp` (`none|acquire|release`), plus scenario
 * setup independent of `locked`.
 * Bounds: current pid 123; live foreign pid 456; dead foreign pid 789; a torn
 * lock file decodes to holder 0 (not alive); at most one attempt loop (2 tries).
 * Properties: ownership invariant (locked implies held+own; held implies own
 * lock file); every acquire outcome matches the source rule per lock state and
 * contention flag; refusals preserve `locked`/`held`; a live holder's lock file
 * is never removed; success always claims the lock; release when unlocked is a
 * no-op, release when locked clears flag/registry/file.
 * Exclusions: fs calls throwing, `chmodIfExists`/`secureDbPermissions`,
 * `readJsonFrom` parsing specifics beyond torn/empty, two runtime processes
 * racing between attempts (loop modeled atomically per acquire).
 */
import { TLA } from 'tla-ts';

type LockFile = 'absent' | 'own' | 'foreign_alive' | 'foreign_dead' | 'torn';
type Scenario = 'fresh' | 'own_unheld' | 'own_held' | 'foreign_dead' | 'foreign_alive' | 'torn';
type Result = 'idle' | 'ok' | 'locked';
type LastOp = 'none' | 'acquire' | 'release';

const PID = 123;
const ALIVE_PID = 456;
const DEAD_PID = 789;

let lock: LockFile = 'absent';
let held = false;
let locked = false;
let contending = false;
let result: Result = 'idle';
let lastOp: LastOp = 'none';

const holderFromFile = (): number => {
  if (lock === 'own') return PID;
  if (lock === 'foreign_alive') return ALIVE_PID;
  if (lock === 'foreign_dead') return DEAD_PID;
  return 0;
};

const isAlive = (pid: number): boolean => pid === PID || pid === ALIVE_PID;

const createExclusive = (): boolean => {
  if (contending) return false;
  if (lock !== 'absent') return false;
  lock = 'own';
  return true;
};

export const setScenario = (scenario: Scenario, contendingFlag: boolean) => {
  if (locked) return;
  contending = contendingFlag;
  result = 'idle';
  lastOp = 'none';
  if (scenario === 'fresh') {
    lock = 'absent';
    held = false;
  } else if (scenario === 'own_unheld') {
    lock = 'own';
    held = false;
  } else if (scenario === 'own_held') {
    lock = 'own';
    held = true;
  } else if (scenario === 'foreign_dead') {
    lock = 'foreign_dead';
    held = false;
  } else if (scenario === 'foreign_alive') {
    lock = 'foreign_alive';
    held = false;
  } else {
    lock = 'torn';
    held = false;
  }
};

export const acquire = () => {
  lastOp = 'acquire';
  // attempt 0
  if (createExclusive()) {
    held = true;
    locked = true;
    result = 'ok';
    return;
  }
  const firstHolder = holderFromFile();
  if (firstHolder === PID && held) {
    result = 'locked';
    return;
  }
  if (firstHolder === PID || !isAlive(firstHolder)) {
    lock = 'absent';
  } else {
    result = 'locked';
    return;
  }
  // attempt 1
  if (createExclusive()) {
    held = true;
    locked = true;
    result = 'ok';
    return;
  }
  const secondHolder = holderFromFile();
  if (secondHolder === PID && held) {
    result = 'locked';
    return;
  }
  if (secondHolder === PID || !isAlive(secondHolder)) {
    lock = 'absent';
  } else {
    result = 'locked';
    return;
  }
  result = 'locked';
};

export const release = () => {
  lastOp = 'release';
  if (!locked) {
    result = 'idle';
    return;
  }
  locked = false;
  held = false;
  lock = 'absent';
  result = 'ok';
};

export const ownershipInvariant = () =>
  (!locked || (held && lock === 'own')) && (!held || lock === 'own') && (!locked || held);

export const acquireAlwaysReportsOutcome = () => lastOp !== 'acquire' || result !== 'idle';

export const acquireOutcomeMatchesSource = TLA.always(
  (before: { lock: LockFile; held: boolean; locked: boolean; contending: boolean }) => {
    if (lastOp !== 'acquire') return true;
    if (before.contending) return result === 'locked';
    if (before.lock === 'foreign_alive') return result === 'locked';
    if (before.lock === 'own' && before.held) return result === 'locked';
    return result === 'ok';
  },
);

export const acquireRefusalPreservesOwnership = TLA.always((before: { locked: boolean; held: boolean }) => {
  if (lastOp !== 'acquire' || result !== 'locked') return true;
  return locked === before.locked && held === before.held;
});

export const liveForeignLockIsNeverRemoved = TLA.always((before: { lock: LockFile; held: boolean }) => {
  if (lastOp !== 'acquire') return true;
  const liveOwned = before.lock === 'own' && before.held;
  if (before.lock === 'foreign_alive' || liveOwned) {
    return lock === before.lock && held === before.held;
  }
  return true;
});

export const acquireSuccessClaimsOwnership = () => {
  if (lastOp !== 'acquire' || result !== 'ok') return true;
  return locked && held && lock === 'own';
};

export const releaseBehaviorMatchesSource = TLA.always(
  (before: { lock: LockFile; held: boolean; locked: boolean }) => {
    if (lastOp !== 'release') return true;
    if (!before.locked) {
      return !locked && held === before.held && lock === before.lock;
    }
    return !locked && !held && lock === 'absent';
  },
);
