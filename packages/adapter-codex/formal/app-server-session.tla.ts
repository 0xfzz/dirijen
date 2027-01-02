/**
 * MODELED — mirrors the in-session lifecycle in
 * `packages/adapter-codex/src/app-server-session.ts` (`openThread`): `send`
 * active turn/attention binding and finally cleanup, `bootstrap` announcement
 * latch, `turn/completed` error-seen suppression, `interrupt`/`steer`
 * active-turn guards, and server approval-request responses. The module
 * imports `@dirijen/exec` and its RPC/codex-mcp transport, whose Node built-ins
 * TLA-ts cannot load; `decisionFor` is mirrored from `app-server-events.ts`.
 *
 * State: `sendPhase`, `attention`, `turnErrorSeen`, `sessionStarted`,
 * `lastNotificationEffect`, `lastControl`, `controlActiveAtCall`.
 * Bounds: literal phase/attention/effect enums; 2 notification error windows.
 * No constraints or symmetry reductions.
 * Exclusions: RPC transport/framing and timeouts, thread/start|resume|fork
 * handshake errors, MCP status notifications, concurrent sends (runtime
 * single-turn lock), post-exit calls, full non-error notification catalogue
 * (`rules.tla.ts` maps them), exit/queue cleanup (`app-server-exit.tla.ts`),
 * exact DirijenError construction/text for `steer` and `next()`.
 */
import { TLA } from 'tla-ts';

type SendPhase = 'idle' | 'requesting' | 'active' | 'completed' | 'start_failed' | 'aborted';
type AttentionMode = 'none' | 'without_on_request' | 'with_on_request';
type NotificationEffect =
  'none' | 'provider_error_and_completed' | 'failed_completed_suppressed' | 'error_event' | 'other';
type NotificationKind =
  | 'turn_completed_failed'
  | 'error_event'
  | 'turn_completed_ok'
  | 'retry_event'
  | 'silent'
  | 'unknown_raw'
  | 'other_thread_error';
type ControlOutcome = 'none' | 'interrupt_sent' | 'interrupt_skipped' | 'steer_sent' | 'steer_rejected';
type RequestKind = 'unknown_method' | 'known_draft';
type RequestOutcome =
  | 'selected_accept'
  | 'selected_acceptForSession'
  | 'selected_decline'
  | 'selected_cancel'
  | 'selected_unknown'
  | 'approved'
  | 'cancelled'
  | 'timed_out'
  | 'rejected'
  | 'on_request_rejected';
type RequestResponse =
  | 'error_unhandled'
  | 'decline_no_attention'
  | 'cancel_on_reject'
  | 'decision_accept'
  | 'decision_acceptForSession'
  | 'decision_decline'
  | 'decision_cancel';

let sendPhase: SendPhase = 'idle';
let attention: AttentionMode = 'none';
let turnErrorSeen = false;
let sessionStarted: 0 | 1 | 2 = 0;
let lastNotificationEffect: NotificationEffect = 'none';
let lastControl: ControlOutcome = 'none';
let controlActiveAtCall = false;

const isActiveTurn = (): boolean => sendPhase === 'active';
const isSending = (): boolean => sendPhase === 'requesting' || sendPhase === 'active';

export const bootstrap = () => {
  if (sessionStarted === 1 || sessionStarted === 2) return;
  sessionStarted = 1;
};

export const beginSend = (nextAttention: AttentionMode) => {
  if (
    sendPhase !== 'idle' &&
    sendPhase !== 'completed' &&
    sendPhase !== 'start_failed' &&
    sendPhase !== 'aborted'
  ) {
    return;
  }
  sendPhase = 'requesting';
  attention = nextAttention;
};

export const turnStarted = () => {
  if (sendPhase !== 'requesting') return;
  sendPhase = 'active';
  turnErrorSeen = false;
  lastNotificationEffect = 'none';
  if (sessionStarted === 0) sessionStarted = 1;
};

export const turnStartFailed = () => {
  if (sendPhase !== 'requesting') return;
  sendPhase = 'start_failed';
  attention = 'none';
};

export const completeTurn = () => {
  if (sendPhase !== 'active') return;
  sendPhase = 'completed';
  attention = 'none';
};

export const abortSend = () => {
  if (sendPhase !== 'requesting' && sendPhase !== 'active') return;
  sendPhase = 'aborted';
  attention = 'none';
};

export const notification = (kind: NotificationKind) => {
  if (kind === 'turn_completed_failed') {
    lastNotificationEffect = turnErrorSeen ? 'failed_completed_suppressed' : 'provider_error_and_completed';
    return;
  }
  if (kind === 'error_event') {
    lastNotificationEffect = 'error_event';
    turnErrorSeen = true;
    return;
  }
  lastNotificationEffect = 'other';
};

export const interrupt = () => {
  controlActiveAtCall = isActiveTurn();
  lastControl = controlActiveAtCall ? 'interrupt_sent' : 'interrupt_skipped';
};

export const steer = () => {
  controlActiveAtCall = isActiveTurn();
  lastControl = controlActiveAtCall ? 'steer_sent' : 'steer_rejected';
};

function decisionForModeled(outcome: RequestOutcome): RequestResponse {
  if (outcome === 'selected_accept') return 'decision_accept';
  if (outcome === 'selected_acceptForSession') return 'decision_acceptForSession';
  if (outcome === 'selected_decline') return 'decision_decline';
  if (outcome === 'selected_cancel') return 'decision_cancel';
  if (outcome === 'selected_unknown') return 'decision_decline';
  if (outcome === 'approved') return 'decision_accept';
  if (outcome === 'cancelled' || outcome === 'timed_out') return 'decision_cancel';
  return 'decision_decline';
}

function serverRequestResponse(
  kind: RequestKind,
  outcome: RequestOutcome,
  usableAttention: boolean,
): RequestResponse {
  if (kind === 'unknown_method') return 'error_unhandled';
  if (!usableAttention) return 'decline_no_attention';
  if (outcome === 'on_request_rejected') return 'cancel_on_reject';
  return decisionForModeled(outcome);
}

export const notificationEffectMatchesErrorSeen = () => {
  if (lastNotificationEffect === 'provider_error_and_completed') return !turnErrorSeen;
  if (lastNotificationEffect === 'failed_completed_suppressed') return turnErrorSeen;
  if (lastNotificationEffect === 'error_event') return turnErrorSeen;
  return true;
};

export const errorSeenStepRules = TLA.always(
  (before: { turnErrorSeen: boolean; sendPhase: SendPhase; lastNotificationEffect: NotificationEffect }) => {
    if (lastNotificationEffect === 'other') return turnErrorSeen === before.turnErrorSeen;
    if (lastNotificationEffect === 'provider_error_and_completed') {
      return !turnErrorSeen && !before.turnErrorSeen;
    }
    if (lastNotificationEffect === 'failed_completed_suppressed') {
      return turnErrorSeen && before.turnErrorSeen;
    }
    if (lastNotificationEffect === 'error_event') return turnErrorSeen;
    if (!turnErrorSeen && before.turnErrorSeen) return sendPhase === 'active';
    return turnErrorSeen === before.turnErrorSeen;
  },
);

export const sessionStartStepRules = TLA.always((before: { sessionStarted: 0 | 1 | 2 }) => {
  if (sessionStarted < before.sessionStarted) return false;
  if (sessionStarted > before.sessionStarted) {
    return before.sessionStarted === 0 && sessionStarted === 1;
  }
  return true;
});

export const sessionStartLatchFiresAtMostOnce = () => sessionStarted <= 1;

export const attentionOnlyWhileSendIsInFlight = () =>
  attention === 'none' || sendPhase === 'requesting' || sendPhase === 'active';

export const activeTurnImpliesSendInFlight = () => !isActiveTurn() || isSending();

export const controlGuardsFollowActiveTurn = () => {
  if (lastControl === 'interrupt_sent' || lastControl === 'steer_sent') {
    return controlActiveAtCall;
  }
  if (lastControl === 'interrupt_skipped' || lastControl === 'steer_rejected') {
    return !controlActiveAtCall;
  }
  return true;
};

export const serverRequestRulesHold = () => {
  if (serverRequestResponse('unknown_method', 'approved', true) !== 'error_unhandled') return false;
  if (serverRequestResponse('unknown_method', 'on_request_rejected', false) !== 'error_unhandled') {
    return false;
  }
  if (serverRequestResponse('known_draft', 'approved', false) !== 'decline_no_attention') {
    return false;
  }
  if (serverRequestResponse('known_draft', 'on_request_rejected', true) !== 'cancel_on_reject') {
    return false;
  }
  return (
    serverRequestResponse('known_draft', 'selected_accept', true) === 'decision_accept' &&
    serverRequestResponse('known_draft', 'selected_acceptForSession', true) === 'decision_acceptForSession' &&
    serverRequestResponse('known_draft', 'selected_decline', true) === 'decision_decline' &&
    serverRequestResponse('known_draft', 'selected_cancel', true) === 'decision_cancel' &&
    serverRequestResponse('known_draft', 'selected_unknown', true) === 'decision_decline' &&
    serverRequestResponse('known_draft', 'approved', true) === 'decision_accept' &&
    serverRequestResponse('known_draft', 'cancelled', true) === 'decision_cancel' &&
    serverRequestResponse('known_draft', 'timed_out', true) === 'decision_cancel' &&
    serverRequestResponse('known_draft', 'rejected', true) === 'decision_decline'
  );
};
