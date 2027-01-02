/**
 * MODELED — mirrors the Pi adapter `run` wrapper lifecycle in
 * `packages/adapter-pi/src/pi.ts` (`run`): open the RPC session, optionally
 * attach a one-shot abort listener that invokes `session.interrupt()`, forward
 * `session.send`, then in `finally` remove the listener and close the session
 * even when sending throws. The module imports the protocol/platform/transport
 * runtime whose Node/Effect dependencies TLA-ts cannot load, so the wrapper
 * control flow is mirrored here. Open-session bootstrap and post-open exit
 * semantics are covered by `session-open.tla.ts` / `session-exit.tla.ts`.
 *
 * State: `phase` (`idle|opening|sending|closing|done|open_failed`), `signal`
 * (`none|present`), `listenerActive`, counters `addCalls`/`removeCalls`/
 * `interruptCalls`/`closeCalls`, and `sendOutcome`.
 * Bounds: one run lifecycle, at most one abort event while the listener is
 * active, literal phases/outcomes.
 * No constraints or symmetry reductions.
 * Properties: only a present signal attaches/removes one listener after open
 * succeeds; the abort listener invokes interrupt at most once and only while
 * active, and once-fired listener cannot fire again; send completion or throw
 * removes the listener synchronously and then closes; close runs exactly once
 * and only after send completion/throw and listener removal; terminal `done`
 * implies closed and listener-free, while failed open never attaches/removes/
 * interrupts/closes and never sends; counters never decrease and terminal
 * phases never leave their terminal state.
 * Exclusions: real `openPiSession`/RPC transport, `session.send` event
 * streaming or concurrency, `close` throwing/rejection timing, already-aborted
 * or abort-during-open signals (native EventTarget semantics), interrupt
 * promise rejection/`void` discard, multiple concurrent `run` invocations.
 *
 * @covers packages/adapter-pi/src/pi.ts
 */
import { TLA } from 'tla-ts';

type Phase = 'idle' | 'opening' | 'sending' | 'closing' | 'done' | 'open_failed';
type SignalPreset = 'none' | 'present';
type SendOutcome = 'none' | 'completed' | 'threw';

let phase: Phase = 'idle';
let signal: SignalPreset = 'none';
let listenerActive = false;
let addCalls: 0 | 1 = 0;
let removeCalls: 0 | 1 = 0;
let interruptCalls: 0 | 1 = 0;
let closeCalls: 0 | 1 = 0;
let sendOutcome: SendOutcome = 'none';

export const beginRun = (signalPreset: SignalPreset) => {
  if (phase !== 'idle') return;
  phase = 'opening';
  signal = signalPreset;
};

export const openSucceeds = () => {
  if (phase !== 'opening') return;
  phase = 'sending';
  if (signal === 'present') {
    listenerActive = true;
    addCalls = 1;
  }
};

export const openFails = () => {
  if (phase !== 'opening') return;
  phase = 'open_failed';
  listenerActive = false;
};

export const abortFires = () => {
  if (phase !== 'sending' || !listenerActive) return;
  listenerActive = false;
  interruptCalls = 1;
};

export const sendFinishes = (outcome: 'completed' | 'threw') => {
  if (phase !== 'sending') return;
  sendOutcome = outcome;
  if (signal === 'present') {
    listenerActive = false;
    removeCalls = 1;
  }
  phase = 'closing';
};

export const closeCompletes = () => {
  if (phase !== 'closing') return;
  closeCalls = 1;
  phase = 'done';
};

export const abortOnlyInterruptsOnceWhileActive = () =>
  interruptCalls <= 1 &&
  (interruptCalls === 0 || (signal === 'present' && addCalls === 1 && !listenerActive));

export const listenerLifecycleMatchesSignal = () => {
  if (addCalls === 0) return removeCalls === 0 && !listenerActive && interruptCalls === 0;
  return signal === 'present' && removeCalls <= 1;
};

export const closeRunsOnlyAfterSendAndListenerRemoval = () =>
  closeCalls === 1
    ? phase === 'done' &&
      sendOutcome !== 'none' &&
      !listenerActive &&
      (signal === 'none' || removeCalls === 1)
    : phase !== 'done';

export const doneIsClean = () => {
  if (phase === 'idle') {
    return (
      signal === 'none' &&
      !listenerActive &&
      addCalls === 0 &&
      removeCalls === 0 &&
      interruptCalls === 0 &&
      closeCalls === 0 &&
      sendOutcome === 'none'
    );
  }
  if (phase === 'opening') {
    return (
      !listenerActive &&
      addCalls === 0 &&
      removeCalls === 0 &&
      interruptCalls === 0 &&
      closeCalls === 0 &&
      sendOutcome === 'none'
    );
  }
  if (phase === 'sending') {
    const expectedRemove = 0;
    return (
      addCalls === (signal === 'present' ? 1 : 0) &&
      removeCalls === expectedRemove &&
      closeCalls === 0 &&
      sendOutcome === 'none' &&
      listenerActive === (signal === 'present' && interruptCalls === 0)
    );
  }
  if (phase === 'closing') {
    return (
      closeCalls === 0 &&
      sendOutcome !== 'none' &&
      !listenerActive &&
      removeCalls === (signal === 'present' ? 1 : 0)
    );
  }
  if (phase === 'done') {
    return (
      closeCalls === 1 &&
      sendOutcome !== 'none' &&
      !listenerActive &&
      removeCalls === (signal === 'present' ? 1 : 0)
    );
  }
  if (phase === 'open_failed') {
    return (
      !listenerActive &&
      addCalls === 0 &&
      removeCalls === 0 &&
      interruptCalls === 0 &&
      closeCalls === 0 &&
      sendOutcome === 'none'
    );
  }
  return false;
};

export const cleanupCountersNeverDecrease = TLA.always(
  (before: { addCalls: 0 | 1; removeCalls: 0 | 1; interruptCalls: 0 | 1; closeCalls: 0 | 1 }) =>
    before.addCalls <= addCalls &&
    before.removeCalls <= removeCalls &&
    before.interruptCalls <= interruptCalls &&
    before.closeCalls <= closeCalls,
);

export const terminalPhaseIsStable = TLA.always((before: { phase: Phase }) => {
  if (before.phase === 'done') return phase === 'done';
  if (before.phase === 'open_failed') return phase === 'open_failed';
  return true;
});
