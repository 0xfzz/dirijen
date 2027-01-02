/**
 * MODELED — mirrors the long-lived session rules in
 * `packages/exec/src/adapters/exec-session.ts`: one shared `inFlightNext`
 * `process.next()` promise (`nextLine`), `control()` reply waiting/skipping/
 * refusal/timeout mapping, and `send()` turn-frame/event loop terminal paths.
 * Production imports Effect, the NDJSON transports and `@dirijen/exec`, whose
 * Node built-ins TLA-ts cannot load. Close-scope idempotency is modeled in
 * `exec-session-close.tla.ts`.
 *
 * State: `sendActive`, `sendOutcome`, `sendEventEffect`, `nativeId`,
 * `controlActive`, `controlOutcome`, `controlSkipped`, `lastControlLine`,
 * `underlyingPending` (`0|1|2`, 2 unreachable by construction).
 * Bounds: literal enums; one in-flight line at a time.
 * No constraints or symmetry reductions.
 * Exclusions: staged MCP config/process spawn/failure cleanup, real
 * `safeMapLine` mapping rules, streamFormat/rule compilation wiring (shared
 * `compileRulesForSpec` mirror in `compile-rules.tla.ts`), timers/Effect
 * interruptions, `setMode` mode translation, close semantics (separate model),
 * concurrent send/control (source notes a turn never runs during a control operation).
 */
import { TLA } from 'tla-ts';

type SendOutcome = 'none' | 'completed' | 'fatal_error' | 'eof' | 'aborted';
type SendEventEffect =
  | 'none'
  | 'blank_ignored'
  | 'delta_yielded'
  | 'session_started'
  | 'nonfatal_error'
  | 'fatal_error_and_completed'
  | 'turn_completed'
  | 'eof_error_and_completed';
type SendLine =
  'blank' | 'normal' | 'session_started' | 'nonfatal_error' | 'fatal_error' | 'turn_completed' | 'eof';
type ControlOutcome =
  'none' | 'success_reply' | 'success_no_reply' | 'refused' | 'timeout_eof' | 'timeout_pending';
type ControlLine = 'none' | 'blank' | 'invalid_json' | 'non_answer' | 'answer_ok' | 'answer_refused' | 'eof';

let sendActive = false;
let sendOutcome: SendOutcome = 'none';
let sendEventEffect: SendEventEffect = 'none';
let nativeId: 'none' | 'sess-1' = 'none';
let controlActive = false;
let controlOutcome: ControlOutcome = 'none';
let controlSkipped = false;
let lastControlLine: ControlLine = 'none';
let underlyingPending: 0 | 1 | 2 = 0;

function acquireLine(): void {
  if (underlyingPending === 0) underlyingPending = 1;
}

export const beginSend = () => {
  if (sendActive || controlActive) return;
  sendActive = true;
  sendOutcome = 'none';
  sendEventEffect = 'none';
  acquireLine();
};

export const beginControl = (replyExpected: boolean) => {
  if (sendActive || controlActive) return;
  controlSkipped = false;
  lastControlLine = 'none';
  if (!replyExpected) {
    controlOutcome = 'success_no_reply';
    return;
  }
  controlOutcome = 'none';
  controlActive = true;
  acquireLine();
};

export const sendLine = (line: SendLine) => {
  if (!sendActive) return;
  if (line === 'blank') {
    sendEventEffect = 'blank_ignored';
    return;
  }
  if (line === 'normal') {
    sendEventEffect = 'delta_yielded';
    return;
  }
  if (line === 'session_started') {
    sendEventEffect = 'session_started';
    nativeId = 'sess-1';
    return;
  }
  if (line === 'nonfatal_error') {
    sendEventEffect = 'nonfatal_error';
    return;
  }
  if (line === 'fatal_error') {
    sendActive = false;
    sendOutcome = 'fatal_error';
    sendEventEffect = 'fatal_error_and_completed';
    underlyingPending = 0;
    return;
  }
  if (line === 'turn_completed') {
    sendActive = false;
    sendOutcome = 'completed';
    sendEventEffect = 'turn_completed';
    underlyingPending = 0;
    return;
  }
  sendActive = false;
  sendOutcome = 'eof';
  sendEventEffect = 'eof_error_and_completed';
  underlyingPending = 0;
};

export const abortSend = () => {
  if (!sendActive) return;
  sendActive = false;
  sendOutcome = 'aborted';
  sendEventEffect = 'none';
};

export const controlReplyLine = (line: ControlLine) => {
  if (!controlActive) return;
  lastControlLine = line;
  if (line === 'blank' || line === 'invalid_json' || line === 'non_answer') {
    controlSkipped = true;
    return;
  }
  if (line === 'answer_ok') {
    controlActive = false;
    controlOutcome = 'success_reply';
    underlyingPending = 0;
    return;
  }
  if (line === 'answer_refused') {
    controlActive = false;
    controlOutcome = 'refused';
    underlyingPending = 0;
    return;
  }
  controlActive = false;
  controlOutcome = 'timeout_eof';
  underlyingPending = 0;
};

export const controlTimesOut = () => {
  if (!controlActive) return;
  controlActive = false;
  controlOutcome = 'timeout_pending';
};

export const orphanLineArrives = () => {
  if (underlyingPending !== 1 || sendActive || controlActive) return;
  underlyingPending = 0;
};

export const atMostOneUnderlyingNextCall = () => underlyingPending <= 1;

export const waitingOperationsAlwaysOwnTheInFlightLine = () =>
  (!sendActive && !controlActive) || underlyingPending === 1;

export const sendAndControlNeverOverlap = () => !(sendActive && controlActive);

export const sendOutcomeMatchesActiveState = () =>
  (!sendActive || sendOutcome === 'none') && (sendOutcome === 'none' || !sendActive);

export const controlOutcomeMatchesActiveState = () => !controlActive || controlOutcome === 'none';

export const sendEventEffectsMatchTerminalPaths = () => {
  if (
    sendEventEffect === 'fatal_error_and_completed' ||
    sendEventEffect === 'turn_completed' ||
    sendEventEffect === 'eof_error_and_completed'
  ) {
    if (sendActive) return false;
    if (sendEventEffect === 'fatal_error_and_completed') return sendOutcome === 'fatal_error';
    if (sendEventEffect === 'turn_completed') return sendOutcome === 'completed';
    return sendOutcome === 'eof';
  }
  if (
    sendEventEffect === 'blank_ignored' ||
    sendEventEffect === 'delta_yielded' ||
    sendEventEffect === 'session_started' ||
    sendEventEffect === 'nonfatal_error'
  ) {
    return sendActive && sendOutcome === 'none' && underlyingPending === 1;
  }
  return true;
};

export const sessionStartedEventUpdatesNativeId = () =>
  sendEventEffect !== 'session_started' || nativeId === 'sess-1';

export const controlLineResolutionMatchesOutcome = () => {
  if (lastControlLine === 'answer_ok') {
    return !controlActive && controlOutcome === 'success_reply';
  }
  if (lastControlLine === 'answer_refused') {
    return !controlActive && controlOutcome === 'refused';
  }
  if (lastControlLine === 'eof') {
    return !controlActive && controlOutcome === 'timeout_eof';
  }
  if (lastControlLine === 'blank' || lastControlLine === 'invalid_json' || lastControlLine === 'non_answer') {
    return controlSkipped && (controlActive || controlOutcome === 'timeout_pending');
  }
  return true;
};

export const noReplyControlReturnsWithoutWaiting = () =>
  controlOutcome !== 'success_no_reply' || (!controlActive && lastControlLine === 'none');

export const lineRequestStepRules = TLA.always(
  (before: { underlyingPending: 0 | 1 | 2; sendActive: boolean; controlActive: boolean }) => {
    if (underlyingPending > 1) return false;
    if (underlyingPending > before.underlyingPending) {
      return before.underlyingPending === 0 && underlyingPending === 1;
    }
    if (underlyingPending < before.underlyingPending) {
      return !(sendActive || controlActive) || underlyingPending === 1;
    }
    return true;
  },
);

export const controlTimeoutStepRules = TLA.always(
  (before: { controlActive: boolean; controlOutcome: ControlOutcome; underlyingPending: 0 | 1 | 2 }) => {
    if (before.controlActive && controlOutcome === 'timeout_pending') {
      return (
        !controlActive && before.underlyingPending === 1 && underlyingPending === before.underlyingPending
      );
    }
    return true;
  },
);

export const skippedControlLineStepRules = TLA.always(
  (before: { controlActive: boolean; controlSkipped: boolean; lastControlLine: ControlLine }) => {
    if (
      !before.controlSkipped &&
      controlSkipped &&
      (lastControlLine === 'blank' || lastControlLine === 'invalid_json' || lastControlLine === 'non_answer')
    ) {
      return controlActive;
    }
    return true;
  },
);
