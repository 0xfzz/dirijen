/**
 * Session lifecycle — the one place a session's `state` is written.
 *
 * Every write goes through `fsm.transition`, then is published to the bus, the
 * status line and the store, so those three can never disagree about a state.
 */

import type { AdapterCtx, Session } from '@dirijen/protocol';
import { SessionNotFoundError } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';
import { transition } from '../../fsm.ts';
import type { Store } from '../../store.ts';

export interface LifecycleDeps {
  ctx: AdapterCtx;
  store: Store;
  bus: Bus;
  /** Dev: illegal FSM transitions throw. Prod: they log. */
  strict: boolean;
}

export interface Lifecycle {
  /** The session, or `SessionNotFoundError`. */
  require(id: string): Session;
  /** Persist a change that is not a state change. */
  touch(session: Session): void;
  /** A decision: an illegal transition throws in strict mode. */
  setState(session: Session, next: Session['state']): void;
  /**
   * Record how a turn ENDED. Never throws.
   *
   * `setState` is strict on purpose — an illegal transition is an adapter or
   * caller bug and should shout. But this write is not a decision, it is derived
   * truth, and it runs in a `finally`: a refusal there rejects the turn's own
   * promise and leaves the session wedged in `blocked`, claiming a turn is
   * waiting when it is not. So the target is applied and logged, never thrown.
   *
   * Found by interrupting a turn already blocked on a question: the harness
   * reported its own `refusal`, the turn then tried `blocked -> done`, and the
   * throw escaped the `finally`.
   */
  settleState(session: Session, next: Session['state']): void;
  /**
   * Mark a session whose previous runtime stopped mid-turn as `unknown`.
   * Routed through the FSM and bus event stream like every other state write;
   * never throws because recovery is derived truth, not a caller decision.
   */
  recoverState(session: Session): void;
}

export function createLifecycle(deps: LifecycleDeps): Lifecycle {
  const { ctx, store, bus } = deps;

  const move = (session: Session, next: Session['state'], strict: boolean, context?: string): void => {
    if (session.state === next) return;
    session.state = transition(session.state, next, {
      strict,
      onIllegal: (message) =>
        ctx.log.warn({ msg: message, sessionId: session.id, ...(context ? { context } : {}) }),
    });
    session.updatedAt = ctx.clock.now();
    bus.publishRuntime({ type: 'session.state', sessionId: session.id, state: session.state }, session.id);
    store.putSession(session);
  };

  return {
    require(id) {
      const session = store.getSession(id);
      if (!session) throw new SessionNotFoundError(id);
      return session;
    },
    touch(session) {
      session.updatedAt = ctx.clock.now();
      // Coalesced inside the store: rapid non-state touches become one write.
      store.touchSession(session);
    },
    setState: (session, next) => move(session, next, deps.strict),
    settleState: (session, next) => move(session, next, false, 'turn ended'),
    recoverState: (session) => move(session, 'unknown', false, 'runtime restarted'),
  };
}
