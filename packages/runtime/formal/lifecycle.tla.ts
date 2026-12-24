/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/lifecycle.ts`
 * (`createLifecycle`: `require`, `touch`, `setState`, `settleState`) against a
 * fake store/bus/clock/logger AdapterCtx. The real FSM table from
 * `packages/runtime/src/fsm.ts` decides legality.
 *
 * State: `session` record (`state` in 4 harness states, `updatedAt` 0..2),
 * `now` 0..2, `storedState`/`storedUpdatedAt` (fake store), `publishedState`
 * (fake bus), `outcome`, `kind`, `prevState`, `requested`, `prevUpdatedAt`,
 * `strict`, `exists`, `warnedThisAction`.
 * Bounds: states `idle|working|blocked|errored`; clocks 0..2; one session `s1`.
 * Properties: store and bus always agree with the session record; `settleState`
 * never throws and always applies its target; strict `setState` throws without
 * applying on an illegal transition; lenient `setState` and `settleState` apply
 * and log on illegal transitions; same-state writes are no-ops; `touch` only
 * refreshes `updatedAt`; `require` succeeds iff the session exists.
 * Exclusions: real persistence, bus delivery to subscribers, logger message text.
 */
import type { AdapterCtx, HarnessState, Session } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { canTransition } from '../src/fsm.ts';
import type { LifecycleDeps } from '../src/sessions/session/lifecycle.ts';
import { createLifecycle } from '../src/sessions/session/lifecycle.ts';

type S = 'idle' | 'working' | 'blocked' | 'errored';
type Outcome = 'ok' | 'invalid_state' | 'not_found' | 'unexpected';
type Kind = 'none' | 'set' | 'settle' | 'touch' | 'require';

let now: 0 | 1 | 2 = 0;
let storedState: S | 'none' = 'idle';
let storedUpdatedAt: 0 | 1 | 2 = 0;
let publishedState: S | 'none' = 'idle';
let outcome: Outcome = 'ok';
let kind: Kind = 'none';
let prevState: S | 'none' = 'none';
let requested: S | 'none' = 'none';
let prevUpdatedAt: 0 | 1 | 2 = 0;
let strict = true;
let exists = true;
let warnedThisAction = false;

const session = {
  id: 's1',
  state: 'idle' as S,
  updatedAt: 0 as 0 | 1 | 2,
} as unknown as Session;

const ctx = {
  clock: { now: () => now },
  log: {
    debug: () => {},
    info: () => {},
    warn: () => {
      warnedThisAction = true;
    },
    error: () => {},
  },
} as unknown as AdapterCtx;

const depsFor = (strictFlag: boolean): LifecycleDeps =>
  ({
    ctx,
    strict: strictFlag,
    store: {
      getSession: (id: string) => (exists && id === 's1' ? session : undefined),
      putSession: (next: Session) => {
        storedState = next.state as S;
        storedUpdatedAt = next.updatedAt as 0 | 1 | 2;
      },
      touchSession: (next: Session) => {
        storedState = next.state as S;
        storedUpdatedAt = next.updatedAt as 0 | 1 | 2;
      },
    },
    bus: {
      publishRuntime: (event: { type: string; state?: string }) => {
        if (event.state !== undefined) publishedState = event.state as S;
        return { seq: 0 };
      },
    },
  }) as unknown as LifecycleDeps;

const strictLifecycle = createLifecycle(depsFor(true));
const lenientLifecycle = createLifecycle(depsFor(false));

const attempt = (fn: () => void): Outcome => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    if (error instanceof DirijenError) {
      return error.code === 'SESSION_NOT_FOUND' ? 'not_found' : 'invalid_state';
    }
    return 'unexpected';
  }
};

const legal = (from: S | 'none', to: S | 'none'): boolean =>
  from !== 'none' && to !== 'none' && canTransition(from as HarnessState, to as HarnessState);

const resetScenario = () => {
  kind = 'none';
  outcome = 'ok';
  prevState = 'none';
  requested = 'none';
  prevUpdatedAt = 0;
  strict = true;
  warnedThisAction = false;
};

export const advanceNow = (next: 0 | 1 | 2) => {
  resetScenario();
  now = next;
};

export const setExists = (next: boolean) => {
  resetScenario();
  exists = next;
};

export const setState = (next: S, strictFlag: boolean) => {
  prevState = session.state as S;
  prevUpdatedAt = session.updatedAt as 0 | 1 | 2;
  requested = next;
  strict = strictFlag;
  kind = 'set';
  warnedThisAction = false;
  const lifecycle = strictFlag ? strictLifecycle : lenientLifecycle;
  outcome = attempt(() => lifecycle.setState(session, next));
};

export const settleState = (next: S) => {
  prevState = session.state as S;
  prevUpdatedAt = session.updatedAt as 0 | 1 | 2;
  requested = next;
  strict = true;
  kind = 'settle';
  warnedThisAction = false;
  // The strict lifecycle instance still settles leniently by contract.
  outcome = attempt(() => strictLifecycle.settleState(session, next));
};

export const touch = () => {
  prevState = session.state as S;
  prevUpdatedAt = session.updatedAt as 0 | 1 | 2;
  requested = 'none';
  strict = true;
  kind = 'touch';
  warnedThisAction = false;
  outcome = attempt(() => strictLifecycle.touch(session));
};

export const requireSession = () => {
  prevState = session.state as S;
  prevUpdatedAt = session.updatedAt as 0 | 1 | 2;
  requested = 'none';
  strict = true;
  kind = 'require';
  warnedThisAction = false;
  outcome = attempt(() => {
    strictLifecycle.require('s1');
  });
};

export const neverUnexpectedOutcome = () => outcome !== 'unexpected';

export const storeMatchesSession = () =>
  storedState === session.state && storedUpdatedAt === session.updatedAt;

export const busMatchesSession = () => publishedState === session.state;

export const writesNeverThrowUnexpectedly = () =>
  kind !== 'set' && kind !== 'settle' && kind !== 'touch' && kind !== 'require'
    ? true
    : outcome !== 'unexpected';

export const settleAlwaysApplies = () => {
  if (kind !== 'settle') return true;
  if (outcome !== 'ok') return false;
  if (session.state !== requested) return false;
  if (requested === prevState) return session.updatedAt === prevUpdatedAt;
  return session.updatedAt === now;
};

export const strictSetIllegalLeavesState = () => {
  if (kind !== 'set' || !strict) return true;
  if (outcome !== 'invalid_state') return true;
  return (
    session.state === prevState &&
    session.updatedAt === prevUpdatedAt &&
    !warnedThisAction &&
    !legal(prevState, requested)
  );
};

export const lenientSetIllegalApplies = () => {
  if (kind !== 'set' || strict) return true;
  if (outcome !== 'ok') return false;
  if (session.state !== requested) return false;
  if (requested === prevState) return session.updatedAt === prevUpdatedAt && !warnedThisAction;
  return session.updatedAt === now && warnedThisAction === !legal(prevState, requested);
};

export const warnOnlyForAllowedLenientIllegal = () => {
  if (kind !== 'set' && kind !== 'settle') return true;
  const illegal = !legal(prevState, requested);
  const expectsWarn = illegal && (kind === 'settle' || !strict);
  const expectsFailure = illegal && kind === 'set' && strict;
  return warnedThisAction === expectsWarn && outcome === (expectsFailure ? 'invalid_state' : 'ok');
};

export const sameStateWriteIsNoOp = () => {
  if (kind !== 'set' && kind !== 'settle') return true;
  if (requested !== prevState) return true;
  return (
    session.state === prevState &&
    session.updatedAt === prevUpdatedAt &&
    outcome === 'ok' &&
    !warnedThisAction
  );
};

export const touchOnlyRefreshesClock = () => {
  if (kind !== 'touch') return true;
  return session.state === prevState && session.updatedAt === now && outcome === 'ok' && !warnedThisAction;
};

export const requireOutcomeMatchesExistence = () => {
  if (kind !== 'require') return true;
  return (
    (outcome === 'ok') === exists &&
    session.state === prevState &&
    session.updatedAt === prevUpdatedAt &&
    !warnedThisAction
  );
};
