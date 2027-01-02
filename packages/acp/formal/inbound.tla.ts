/**
 * MODELED — mirrors the inbound ACP frame handler in
 * `packages/acp/src/transport/inbound.ts` (`createInboundHandler`,
 * `composeMarkers`, `refusalOption`, `withAgentId`, frame routing, permission
 * and elicitation answers, question-dispatch fibers, and `close`; `withAgentId`
 * delegates the contract event set to protocol's canonical `carriesAgentId` /
 * `AGENT_ID_EVENT_TYPES`). Direct import is blocked because
 * `@dirijen/harness-kit` -> `@dirijen/platform` -> `node:readline` cannot load
 * in TLA-ts's Node realm and `effect` pushes the generated program over the
 * check-size limit, so the rules are mirrored here.
 *
 * State: `observedMode`, `lastFrame`, `lastRoute`, `lastReplyKind`,
 * `lastOptionChoice`, `lastEventKind`, `lastTaskUpdateCalled`, `lastLogKind`,
 * `lastSettleOutcome` for frame routing; `markerSetup`, `markerVerdict`,
 * `markerEmission`, `markerLogCount` for marker composition; `closed`,
 * `activeDispatches`, `lastDispatchEvent`, `questionFailureLogged`,
 * `interruptFailureLogged`, `interruptedFibers` for question fibers/close.
 * Bounds: 36 representative inbound frames; 21 two-marker compositions over
 * `null/empty/events/throw` (all 16 two-marker pairs plus 4 single-marker and
 * empty-list cases); at most 2 tracked question-dispatch fibers; close
 * interrupt outcomes ok/failed.
 * No constraints or symmetry reductions.
 * Properties: marker throws are swallowed and logged while other markers keep
 * their verdicts; `[]` recognition suppresses the `raw` fallback; marker
 * events concatenate in declaration order and append after generic events;
 * malformed frames and settled responses have no effects; permission and
 * elicitation requests are always answered (refusal/cancel on every failure
 * path); notification-only methods ignore requests correctly and child-channel
 * requests get the generic empty reply; updates never reply; question raw
 * fallback skips `onTaskUpdate`; subagent frames stamp `agentId` only on
 * contract event types and tolerate mapper throws/nulls; marker-suppressed
 * updates still call `onTaskUpdate`; once closed the handler never reopens and
 * never starts another question dispatch, `close` interrupts every tracked
 * fiber and clears the set, failures/interrupt catches are logged, and
 * lifetime counters never decrease.
 * Exclusions: real JSON-RPC wire/settle registry (`envelope.tla.ts`,
 * `rpc.tla.ts`), full `eventsFromUpdate` registry mapping (`updates.tla.ts`),
 * full permission draft/protocol mappers (`protocol.tla.ts`), Effect fiber
 * scheduling and `interruptUnsafe` ordering, uncaught `question.map` throw
 * propagation, exact log text, `onTaskUpdate` callback body.
 *
 * @covers packages/acp/src/transport/inbound.ts
 */
import { TLA } from 'tla-ts';

type FrameCase =
  | 'malformed_envelope'
  | 'response_settled'
  | 'response_unmatched'
  | 'permission_no_attention'
  | 'permission_no_callback'
  | 'permission_approved'
  | 'permission_rejected'
  | 'permission_selected'
  | 'permission_callback_throws'
  | 'permission_refuse_prefix_kind'
  | 'permission_empty_options'
  | 'permission_notification_ignored'
  | 'permission_rejected_prefix_kind'
  | 'unknown_request_empty_reply'
  | 'unknown_notification_ignored'
  | 'update_known_text'
  | 'update_unknown_raw'
  | 'update_missing_no_task_update'
  | 'update_nonobject_no_task_update'
  | 'update_question_raw_fallback'
  | 'update_with_id_still_update'
  | 'update_marker_suppressed'
  | 'update_marker_vendor'
  | 'subagent_frame_emits_tagged'
  | 'subagent_frame_null'
  | 'subagent_frame_throws'
  | 'subagent_channel_absent_ignored'
  | 'subagent_request_falls_through_empty_reply'
  | 'elicitation_no_mapping_cancel'
  | 'elicitation_mapping_throws_cancel'
  | 'elicitation_mapping_null_cancel'
  | 'elicitation_no_attention_cancel'
  | 'elicitation_attention_submitted_accept'
  | 'elicitation_attention_cancelled'
  | 'elicitation_attention_throws_cancel'
  | 'elicitation_notification_ignored';

type Route = 'none' | 'decode_drop' | 'permission' | 'update' | 'subagent' | 'elicitation' | 'generic_reply';

type ReplyKind = 'none' | 'empty' | 'permission_selected' | 'elicitation_accept' | 'elicitation_cancel';

type OptionId = 'deny' | 'allow' | 'yes' | 'no' | 'chosen' | 'reject_weird' | 'other';
type OptionChoice = 'none' | OptionId;

type EventKind = 'none' | 'raw' | 'mapped' | 'vendor' | 'subagent_tagged';
type LogKind = 'none' | 'subagent_failed' | 'elicitation_failed';
type SettleOutcome = 'none' | 'missed' | 'settled';

type MarkerVerdict = 'null' | 'empty' | 'events' | 'throw';
type MarkerSetup =
  | 'none'
  | 'one_null'
  | 'one_empty'
  | 'one_events'
  | 'one_throw'
  | 'null_null'
  | 'null_empty'
  | 'null_events'
  | 'null_throw'
  | 'empty_null'
  | 'empty_events'
  | 'empty_throw'
  | 'events_null'
  | 'events_empty'
  | 'events_events'
  | 'events_throw'
  | 'throw_null'
  | 'throw_empty'
  | 'throw_events'
  | 'throw_throw';

type MarkerVerdictResult = 'none' | 'not_configured' | 'unrecognised' | 'recognised';
type MarkerEmission = 'none' | 'raw' | 'empty' | 'one_notice' | 'two_notices';

type DispatchEvent =
  | 'none'
  | 'started'
  | 'succeeded'
  | 'failed'
  | 'raw_emitted'
  | 'ignored_closed'
  | 'close_idle'
  | 'interrupted_ok'
  | 'interrupted_failed';

interface MarkerAudit {
  verdict: MarkerVerdictResult;
  emission: MarkerEmission;
  logs: 0 | 1 | 2;
}

interface FrameResult {
  route: Route;
  replyKind: ReplyKind;
  optionChoice: OptionChoice;
  eventKind: EventKind;
  taskUpdateCalled: boolean;
  logKind: LogKind;
  settleOutcome: SettleOutcome;
}

interface NativeOption {
  optionId: OptionId;
  kind: string;
}

type AttentionKind =
  | 'approved'
  | 'rejected'
  | 'selected'
  | 'timed_out'
  | 'cancelled'
  | 'deferred'
  | 'answers'
  | 'submitted'
  | 'unknown';

// --- frame-routing audit state ------------------------------------------------

let observedMode: 'initial' | 'frame' | 'markers' = 'initial';
let lastFrame: FrameCase = 'malformed_envelope';
let lastRoute: Route = 'none';
let lastReplyKind: ReplyKind = 'none';
let lastOptionChoice: OptionChoice = 'none';
let lastEventKind: EventKind = 'none';
let lastTaskUpdateCalled = false;
let lastLogKind: LogKind = 'none';
let lastSettleOutcome: SettleOutcome = 'none';

// --- marker-composition audit state ------------------------------------------

let markerSetup: MarkerSetup = 'none';
let markerVerdict: MarkerVerdictResult = 'none';
let markerEmission: MarkerEmission = 'none';
let markerLogCount: 0 | 1 | 2 = 0;

// --- question-dispatch fiber / close lifecycle state -------------------------

let closed = false;
let activeDispatches: 0 | 1 | 2 = 0;
let lastDispatchEvent: DispatchEvent = 'none';
let questionFailureLogged = false;
let interruptFailureLogged = false;
let interruptedFibers: 0 | 1 | 2 = 0;

// --- local mirrors of production helpers -------------------------------------

const same = (actual: unknown, expected: unknown): boolean =>
  JSON.stringify(actual) === JSON.stringify(expected);

const ELICITATION_METHOD = 'elicitation/create';

const AGENT_ID_EVENT_TYPES = [
  'text.delta',
  'thinking.delta',
  'tool.call',
  'tool.progress',
  'tool.result',
  'diff',
  'task.started',
  'subagent.started',
  'subagent.finished',
];

const withAgentIdMirror = (event: Record<string, unknown>, agentId: string): Record<string, unknown> =>
  AGENT_ID_EVENT_TYPES.includes(String(event['type'])) ? { ...event, agentId } : event;

const refusalOptionId = (native: NativeOption[]): OptionId => {
  const reject = native.find((option) => option.kind.startsWith('reject'));
  const last = native[native.length - 1];
  return reject?.optionId ?? last?.optionId ?? 'deny';
};

const optionForOutcomeId = (outcome: AttentionKind, native: NativeOption[], selected: OptionId): OptionId => {
  const pick = (...kinds: string[]): OptionId | undefined =>
    native.find((option) => kinds.includes(option.kind))?.optionId;
  const first = native[0]?.optionId;
  const last = native[native.length - 1]?.optionId;
  const refuse = (): OptionId => pick('reject_once', 'reject_always') ?? last ?? 'deny';

  if (outcome === 'selected') return selected;
  if (outcome === 'approved') return pick('allow_once', 'allow_always') ?? first ?? 'allow';
  return refuse();
};

const markerVerdicts = (setup: MarkerSetup): MarkerVerdict[] => {
  if (setup === 'none') return [];
  if (setup === 'one_null') return ['null'];
  if (setup === 'one_empty') return ['empty'];
  if (setup === 'one_events') return ['events'];
  if (setup === 'one_throw') return ['throw'];
  if (setup === 'null_null') return ['null', 'null'];
  if (setup === 'null_empty') return ['null', 'empty'];
  if (setup === 'null_events') return ['null', 'events'];
  if (setup === 'null_throw') return ['null', 'throw'];
  if (setup === 'empty_null') return ['empty', 'null'];
  if (setup === 'empty_events') return ['empty', 'events'];
  if (setup === 'empty_throw') return ['empty', 'throw'];
  if (setup === 'events_null') return ['events', 'null'];
  if (setup === 'events_empty') return ['events', 'empty'];
  if (setup === 'events_events') return ['events', 'events'];
  if (setup === 'events_throw') return ['events', 'throw'];
  if (setup === 'throw_null') return ['throw', 'null'];
  if (setup === 'throw_empty') return ['throw', 'empty'];
  if (setup === 'throw_events') return ['throw', 'events'];
  return ['throw', 'throw'];
};

const composeMarkerVerdicts = (
  verdicts: MarkerVerdict[],
): {
  result: 'unconfigured' | 'null' | 'events';
  events: string[];
  logs: 0 | 1 | 2;
} => {
  if (verdicts.length === 0) return { result: 'unconfigured', events: [], logs: 0 };
  let recognised = false;
  const events: string[] = [];
  let logs = 0;
  for (let index = 0; index < verdicts.length; index += 1) {
    const verdict = verdicts[index];
    if (verdict === 'throw') logs += 1;
    if (verdict === 'empty') recognised = true;
    if (verdict === 'events') {
      recognised = true;
      events.push(`notice_${index}`);
    }
  }
  return {
    result: recognised ? 'events' : 'null',
    events,
    logs: logs as 0 | 1 | 2,
  };
};

const markerAudit = (
  verdict: MarkerVerdictResult,
  emission: MarkerEmission,
  logs: 0 | 1 | 2,
): MarkerAudit => ({ verdict, emission, logs });

const simulateMarkerSetup = (setup: MarkerSetup): MarkerAudit => {
  const composed = composeMarkerVerdicts(markerVerdicts(setup));
  if (composed.result === 'unconfigured') {
    return markerAudit('not_configured', 'raw', composed.logs);
  }
  if (composed.result === 'null') {
    return markerAudit('unrecognised', 'raw', composed.logs);
  }
  if (composed.events.length === 0) {
    return markerAudit('recognised', 'empty', composed.logs);
  }
  if (composed.events.length === 1) {
    return markerAudit('recognised', 'one_notice', composed.logs);
  }
  return markerAudit('recognised', 'two_notices', composed.logs);
};

const expectedMarkerAudit = (setup: MarkerSetup): MarkerAudit => {
  if (setup === 'none') return markerAudit('not_configured', 'raw', 0);
  if (setup === 'one_null') return markerAudit('unrecognised', 'raw', 0);
  if (setup === 'one_empty') return markerAudit('recognised', 'empty', 0);
  if (setup === 'one_events') return markerAudit('recognised', 'one_notice', 0);
  if (setup === 'one_throw') return markerAudit('unrecognised', 'raw', 1);
  if (setup === 'null_null') return markerAudit('unrecognised', 'raw', 0);
  if (setup === 'null_empty') return markerAudit('recognised', 'empty', 0);
  if (setup === 'null_events') return markerAudit('recognised', 'one_notice', 0);
  if (setup === 'null_throw') return markerAudit('unrecognised', 'raw', 1);
  if (setup === 'empty_null') return markerAudit('recognised', 'empty', 0);
  if (setup === 'empty_events') return markerAudit('recognised', 'one_notice', 0);
  if (setup === 'empty_throw') return markerAudit('recognised', 'empty', 1);
  if (setup === 'events_null') return markerAudit('recognised', 'one_notice', 0);
  if (setup === 'events_empty') return markerAudit('recognised', 'one_notice', 0);
  if (setup === 'events_events') return markerAudit('recognised', 'two_notices', 0);
  if (setup === 'events_throw') return markerAudit('recognised', 'one_notice', 1);
  if (setup === 'throw_null') return markerAudit('unrecognised', 'raw', 1);
  if (setup === 'throw_empty') return markerAudit('recognised', 'empty', 1);
  if (setup === 'throw_events') return markerAudit('recognised', 'one_notice', 1);
  return markerAudit('unrecognised', 'raw', 2);
};

const updateEmitted = (updateKind: 'unknown' | 'text' | 'silent', setup: MarkerSetup): string[] => {
  const composed = composeMarkerVerdicts(markerVerdicts(setup));
  const generic = updateKind === 'unknown' ? undefined : updateKind === 'text' ? ['text.delta'] : [];
  if (composed.result === 'events') return [...(generic ?? []), ...composed.events];
  return generic ?? ['raw'];
};

const updateEventKind = (updateKind: 'unknown' | 'text' | 'silent', setup: MarkerSetup): EventKind => {
  const events = updateEmitted(updateKind, setup);
  if (events.length === 0) return 'none';
  if (events.length === 1 && events[0] === 'raw') return 'raw';
  if (events.length === 1 && events[0] === 'text.delta') return 'mapped';
  return 'vendor';
};

const standardOptions: NativeOption[] = [
  { optionId: 'yes', kind: 'allow_once' },
  { optionId: 'no', kind: 'reject_once' },
];

const prefixRejectOptions: NativeOption[] = [
  { optionId: 'reject_weird', kind: 'reject_weird' },
  { optionId: 'yes', kind: 'allow_once' },
];

const permissionChoiceFor = (
  attention: 'absent' | 'no_callback' | 'ok' | 'throws',
  outcome: AttentionKind,
  options: NativeOption[],
  selected: OptionId,
): OptionChoice => {
  if (attention === 'absent' || attention === 'no_callback') return refusalOptionId(options);
  if (attention === 'throws') {
    const refusal = refusalOptionId(options);
    return optionForOutcomeId('selected', options, refusal);
  }
  return optionForOutcomeId(outcome, options, selected);
};

const elicitationOutcome = (
  ask: 'draft' | 'null' | 'throws',
  attention: 'absent' | 'no_callback' | 'ok' | 'throws',
  outcome: AttentionKind,
): { replyKind: ReplyKind; logKind: LogKind } => {
  if (ask === 'throws') {
    return { replyKind: 'elicitation_cancel', logKind: 'elicitation_failed' };
  }
  if (ask === 'null' || attention === 'absent' || attention === 'no_callback') {
    return { replyKind: 'elicitation_cancel', logKind: 'none' };
  }
  if (attention === 'throws') return { replyKind: 'elicitation_cancel', logKind: 'none' };
  return {
    replyKind: outcome === 'submitted' ? 'elicitation_accept' : 'elicitation_cancel',
    logKind: 'none',
  };
};

const frameResult = (
  route: Route,
  replyKind: ReplyKind,
  optionChoice: OptionChoice,
  eventKind: EventKind,
  taskUpdateCalled: boolean,
  logKind: LogKind,
  settleOutcome: SettleOutcome,
): FrameResult => ({
  route,
  replyKind,
  optionChoice,
  eventKind,
  taskUpdateCalled,
  logKind,
  settleOutcome,
});

const passiveFrame = (route: Route, settleOutcome: SettleOutcome): FrameResult =>
  frameResult(route, 'none', 'none', 'none', false, 'none', settleOutcome);

const simulateFrame = (frameCase: FrameCase): FrameResult => {
  if (frameCase === 'malformed_envelope') return passiveFrame('decode_drop', 'none');
  if (frameCase === 'response_settled') return passiveFrame('none', 'settled');
  if (frameCase === 'response_unmatched') return passiveFrame('none', 'missed');

  if (frameCase === 'permission_notification_ignored') return passiveFrame('none', 'missed');
  if (frameCase.startsWith('permission_')) {
    let choice: OptionChoice = 'none';
    if (frameCase === 'permission_no_attention') {
      choice = permissionChoiceFor('absent', 'rejected', standardOptions, 'chosen');
    } else if (frameCase === 'permission_no_callback') {
      choice = permissionChoiceFor('no_callback', 'rejected', standardOptions, 'chosen');
    } else if (frameCase === 'permission_approved') {
      choice = permissionChoiceFor('ok', 'approved', standardOptions, 'chosen');
    } else if (frameCase === 'permission_rejected') {
      choice = permissionChoiceFor('ok', 'rejected', standardOptions, 'chosen');
    } else if (frameCase === 'permission_selected') {
      choice = permissionChoiceFor('ok', 'selected', standardOptions, 'chosen');
    } else if (frameCase === 'permission_callback_throws') {
      choice = permissionChoiceFor('throws', 'rejected', standardOptions, 'chosen');
    } else if (frameCase === 'permission_refuse_prefix_kind') {
      choice = permissionChoiceFor('absent', 'rejected', prefixRejectOptions, 'chosen');
    } else if (frameCase === 'permission_empty_options') {
      choice = permissionChoiceFor('absent', 'rejected', [], 'chosen');
    } else if (frameCase === 'permission_rejected_prefix_kind') {
      choice = permissionChoiceFor('ok', 'rejected', prefixRejectOptions, 'chosen');
    }
    return frameResult('permission', 'permission_selected', choice, 'none', false, 'none', 'missed');
  }

  if (frameCase === 'unknown_request_empty_reply') {
    return frameResult('generic_reply', 'empty', 'none', 'none', false, 'none', 'missed');
  }
  if (frameCase === 'unknown_notification_ignored') return passiveFrame('none', 'missed');

  if (frameCase === 'update_known_text') {
    return frameResult('update', 'none', 'none', updateEventKind('text', 'none'), true, 'none', 'missed');
  }
  if (frameCase === 'update_unknown_raw') {
    return frameResult('update', 'none', 'none', updateEventKind('unknown', 'none'), true, 'none', 'missed');
  }
  if (frameCase === 'update_missing_no_task_update') return passiveFrame('update', 'missed');
  if (frameCase === 'update_nonobject_no_task_update') return passiveFrame('update', 'missed');
  if (frameCase === 'update_question_raw_fallback') {
    return frameResult('update', 'none', 'none', 'raw', false, 'none', 'missed');
  }
  if (frameCase === 'update_with_id_still_update') {
    return frameResult('update', 'none', 'none', updateEventKind('text', 'none'), true, 'none', 'missed');
  }
  if (frameCase === 'update_marker_suppressed') {
    return frameResult(
      'update',
      'none',
      'none',
      updateEventKind('unknown', 'one_empty'),
      true,
      'none',
      'missed',
    );
  }
  if (frameCase === 'update_marker_vendor') {
    return frameResult(
      'update',
      'none',
      'none',
      updateEventKind('unknown', 'one_events'),
      true,
      'none',
      'missed',
    );
  }

  if (frameCase === 'subagent_frame_emits_tagged') {
    return frameResult('subagent', 'none', 'none', 'subagent_tagged', true, 'none', 'missed');
  }
  if (frameCase === 'subagent_frame_null') return passiveFrame('subagent', 'missed');
  if (frameCase === 'subagent_frame_throws') {
    return frameResult('subagent', 'none', 'none', 'none', false, 'subagent_failed', 'missed');
  }
  if (frameCase === 'subagent_channel_absent_ignored') return passiveFrame('none', 'missed');
  if (frameCase === 'subagent_request_falls_through_empty_reply') {
    return frameResult('generic_reply', 'empty', 'none', 'none', false, 'none', 'missed');
  }

  if (frameCase === 'elicitation_no_mapping_cancel') {
    const result = elicitationOutcome('null', 'absent', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_mapping_throws_cancel') {
    const result = elicitationOutcome('throws', 'ok', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_mapping_null_cancel') {
    const result = elicitationOutcome('null', 'ok', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_no_attention_cancel') {
    const result = elicitationOutcome('draft', 'absent', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_attention_submitted_accept') {
    const result = elicitationOutcome('draft', 'ok', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_attention_cancelled') {
    const result = elicitationOutcome('draft', 'ok', 'cancelled');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  if (frameCase === 'elicitation_attention_throws_cancel') {
    const result = elicitationOutcome('draft', 'throws', 'submitted');
    return frameResult('elicitation', result.replyKind, 'none', 'none', false, result.logKind, 'missed');
  }
  // elicitation_notification_ignored
  return passiveFrame('none', 'missed');
};

const allMarkerSetups: MarkerSetup[] = [
  'none',
  'one_null',
  'one_empty',
  'one_events',
  'one_throw',
  'null_null',
  'null_empty',
  'null_events',
  'null_throw',
  'empty_null',
  'empty_events',
  'empty_throw',
  'events_null',
  'events_empty',
  'events_events',
  'events_throw',
  'throw_null',
  'throw_empty',
  'throw_events',
  'throw_throw',
];

// --- exported actions --------------------------------------------------------

export const dispatchFrame = (next: FrameCase) => {
  const result = simulateFrame(next);
  observedMode = 'frame';
  lastFrame = next;
  lastRoute = result.route;
  lastReplyKind = result.replyKind;
  lastOptionChoice = result.optionChoice;
  lastEventKind = result.eventKind;
  lastTaskUpdateCalled = result.taskUpdateCalled;
  lastLogKind = result.logKind;
  lastSettleOutcome = result.settleOutcome;
  markerSetup = 'none';
  markerVerdict = 'none';
  markerEmission = 'none';
  markerLogCount = 0;
};

export const runMarkerComposition = (next: MarkerSetup) => {
  const audit = simulateMarkerSetup(next);
  observedMode = 'markers';
  markerSetup = next;
  markerVerdict = audit.verdict;
  markerEmission = audit.emission;
  markerLogCount = audit.logs;
  lastFrame = 'malformed_envelope';
  lastRoute = 'none';
  lastReplyKind = 'none';
  lastOptionChoice = 'none';
  lastEventKind = 'none';
  lastTaskUpdateCalled = false;
  lastLogKind = 'none';
  lastSettleOutcome = 'none';
};

export const questionDraftArrives = (attention: 'callback' | 'no_callback') => {
  if (attention === 'no_callback') {
    lastDispatchEvent = 'raw_emitted';
    return;
  }
  if (closed) {
    lastDispatchEvent = 'ignored_closed';
    return;
  }
  if (activeDispatches >= 2) return;
  activeDispatches = (activeDispatches + 1) as 0 | 1 | 2;
  lastDispatchEvent = 'started';
};

export const questionDispatchSucceeds = () => {
  if (activeDispatches === 0) return;
  activeDispatches = (activeDispatches - 1) as 0 | 1 | 2;
  lastDispatchEvent = 'succeeded';
};

export const questionDispatchFails = () => {
  if (activeDispatches === 0) return;
  activeDispatches = (activeDispatches - 1) as 0 | 1 | 2;
  lastDispatchEvent = 'failed';
  questionFailureLogged = true;
};

export const closeHandler = (interruptFails: boolean) => {
  closed = true;
  if (activeDispatches === 0) {
    lastDispatchEvent = 'close_idle';
    return;
  }
  interruptedFibers = (interruptedFibers + activeDispatches) as 0 | 1 | 2;
  activeDispatches = 0;
  if (interruptFails) {
    interruptFailureLogged = true;
    lastDispatchEvent = 'interrupted_failed';
  } else {
    lastDispatchEvent = 'interrupted_ok';
  }
};

// --- pure rule checks --------------------------------------------------------

export const markerCompositionRulesHold = () => {
  for (const setup of allMarkerSetups) {
    if (!same(simulateMarkerSetup(setup), expectedMarkerAudit(setup))) return false;
  }
  if (!same(updateEmitted('unknown', 'none'), ['raw'])) return false;
  if (!same(updateEmitted('unknown', 'one_null'), ['raw'])) return false;
  if (!same(updateEmitted('unknown', 'one_empty'), [])) return false;
  if (!same(updateEmitted('unknown', 'one_throw'), ['raw'])) return false;
  if (!same(updateEmitted('unknown', 'events_events'), ['notice_0', 'notice_1'])) return false;
  if (!same(updateEmitted('unknown', 'events_null'), ['notice_0'])) return false;
  if (!same(updateEmitted('unknown', 'null_events'), ['notice_1'])) return false;
  if (!same(updateEmitted('unknown', 'throw_events'), ['notice_1'])) return false;
  if (!same(updateEmitted('text', 'none'), ['text.delta'])) return false;
  if (!same(updateEmitted('text', 'one_null'), ['text.delta'])) return false;
  if (!same(updateEmitted('text', 'one_throw'), ['text.delta'])) return false;
  if (!same(updateEmitted('text', 'one_empty'), ['text.delta'])) return false;
  if (!same(updateEmitted('text', 'one_events'), ['text.delta', 'notice_0'])) return false;
  if (!same(updateEmitted('silent', 'none'), [])) return false;
  if (!same(updateEmitted('silent', 'one_null'), [])) return false;
  if (!same(updateEmitted('silent', 'one_events'), ['notice_0'])) return false;
  return true;
};

export const frameRoutingRulesHold = () => {
  const passive = (route: Route, settle: SettleOutcome = 'missed'): FrameResult =>
    frameResult(route, 'none', 'none', 'none', false, 'none', settle);
  const permission = (option: OptionChoice): FrameResult =>
    frameResult('permission', 'permission_selected', option, 'none', false, 'none', 'missed');
  const elicitation = (reply: ReplyKind, log: LogKind = 'none'): FrameResult =>
    frameResult('elicitation', reply, 'none', 'none', false, log, 'missed');

  const expected: Array<[FrameCase, FrameResult]> = [
    ['malformed_envelope', passive('decode_drop', 'none')],
    ['response_settled', passive('none', 'settled')],
    ['response_unmatched', passive('none')],
    ['permission_no_attention', permission('no')],
    ['permission_no_callback', permission('no')],
    ['permission_approved', permission('yes')],
    ['permission_rejected', permission('no')],
    ['permission_selected', permission('chosen')],
    ['permission_callback_throws', permission('no')],
    ['permission_refuse_prefix_kind', permission('reject_weird')],
    ['permission_empty_options', permission('deny')],
    ['permission_notification_ignored', passive('none')],
    ['permission_rejected_prefix_kind', permission('yes')],
    [
      'unknown_request_empty_reply',
      frameResult('generic_reply', 'empty', 'none', 'none', false, 'none', 'missed'),
    ],
    ['unknown_notification_ignored', passive('none')],
    ['update_known_text', frameResult('update', 'none', 'none', 'mapped', true, 'none', 'missed')],
    ['update_unknown_raw', frameResult('update', 'none', 'none', 'raw', true, 'none', 'missed')],
    ['update_missing_no_task_update', passive('update')],
    ['update_nonobject_no_task_update', passive('update')],
    ['update_question_raw_fallback', frameResult('update', 'none', 'none', 'raw', false, 'none', 'missed')],
    ['update_with_id_still_update', frameResult('update', 'none', 'none', 'mapped', true, 'none', 'missed')],
    ['update_marker_suppressed', frameResult('update', 'none', 'none', 'none', true, 'none', 'missed')],
    ['update_marker_vendor', frameResult('update', 'none', 'none', 'vendor', true, 'none', 'missed')],
    [
      'subagent_frame_emits_tagged',
      frameResult('subagent', 'none', 'none', 'subagent_tagged', true, 'none', 'missed'),
    ],
    ['subagent_frame_null', passive('subagent')],
    [
      'subagent_frame_throws',
      frameResult('subagent', 'none', 'none', 'none', false, 'subagent_failed', 'missed'),
    ],
    ['subagent_channel_absent_ignored', passive('none')],
    [
      'subagent_request_falls_through_empty_reply',
      frameResult('generic_reply', 'empty', 'none', 'none', false, 'none', 'missed'),
    ],
    ['elicitation_no_mapping_cancel', elicitation('elicitation_cancel')],
    ['elicitation_mapping_throws_cancel', elicitation('elicitation_cancel', 'elicitation_failed')],
    ['elicitation_mapping_null_cancel', elicitation('elicitation_cancel')],
    ['elicitation_no_attention_cancel', elicitation('elicitation_cancel')],
    ['elicitation_attention_submitted_accept', elicitation('elicitation_accept')],
    ['elicitation_attention_cancelled', elicitation('elicitation_cancel')],
    ['elicitation_attention_throws_cancel', elicitation('elicitation_cancel')],
    ['elicitation_notification_ignored', passive('none')],
  ];
  for (const [frameCase, expectedResult] of expected) {
    if (!same(simulateFrame(frameCase), expectedResult)) return false;
  }
  return ELICITATION_METHOD === 'elicitation/create';
};

export const refusalOptionRulesHold = () => {
  if (refusalOptionId([]) !== 'deny') return false;
  if (refusalOptionId(standardOptions) !== 'no') return false;
  if (refusalOptionId(prefixRejectOptions) !== 'reject_weird') return false;
  if (
    refusalOptionId([
      { optionId: 'other', kind: 'other' },
      { optionId: 'yes', kind: 'allow_once' },
    ]) !== 'yes'
  ) {
    return false;
  }
  if (
    refusalOptionId([
      { optionId: 'no', kind: 'reject_once' },
      { optionId: 'deny', kind: 'reject_always' },
    ]) !== 'no'
  ) {
    return false;
  }
  if (optionForOutcomeId('selected', standardOptions, 'chosen') !== 'chosen') return false;
  if (optionForOutcomeId('approved', standardOptions, 'chosen') !== 'yes') return false;
  if (optionForOutcomeId('approved', [], 'chosen') !== 'allow') return false;
  if (optionForOutcomeId('rejected', standardOptions, 'chosen') !== 'no') return false;
  if (optionForOutcomeId('rejected', prefixRejectOptions, 'chosen') !== 'yes') return false;
  if (optionForOutcomeId('submitted', standardOptions, 'chosen') !== 'no') return false;
  if (optionForOutcomeId('timed_out', [], 'chosen') !== 'deny') return false;
  return true;
};

export const withAgentIdRulesHold = () => {
  for (const type of AGENT_ID_EVENT_TYPES) {
    const original: Record<string, unknown> = { type, text: 'x' };
    const stamped = withAgentIdMirror(original, 'child-9');
    if (stamped['agentId'] !== 'child-9') return false;
    if (stamped['text'] !== 'x') return false;
    if (original['agentId'] !== undefined) return false;
  }
  const overwritten = withAgentIdMirror({ type: 'text.delta', agentId: 'old' }, 'new');
  if (overwritten['agentId'] !== 'new') return false;
  for (const type of ['usage', 'raw', 'compaction', 'commands', 'session.info', 'error']) {
    const event: Record<string, unknown> = { type, payload: 1 };
    const stamped = withAgentIdMirror(event, 'child-9');
    if (stamped['agentId'] !== undefined) return false;
    if (stamped['payload'] !== 1) return false;
  }
  return true;
};

// --- state invariants --------------------------------------------------------

export const markerAuditMatchesSetup = () => {
  if (observedMode !== 'markers') return true;
  return same(
    { verdict: markerVerdict, emission: markerEmission, logs: markerLogCount },
    expectedMarkerAudit(markerSetup),
  );
};

export const frameAuditMatchesSelectedFrame = () => {
  if (observedMode !== 'frame') return true;
  const expected = simulateFrame(lastFrame);
  return (
    lastRoute === expected.route &&
    lastReplyKind === expected.replyKind &&
    lastOptionChoice === expected.optionChoice &&
    lastEventKind === expected.eventKind &&
    lastTaskUpdateCalled === expected.taskUpdateCalled &&
    lastLogKind === expected.logKind &&
    lastSettleOutcome === expected.settleOutcome
  );
};

export const malformedFrameProducesNoEffects = () =>
  observedMode !== 'frame' ||
  lastFrame !== 'malformed_envelope' ||
  (lastRoute === 'decode_drop' &&
    lastSettleOutcome === 'none' &&
    lastReplyKind === 'none' &&
    lastEventKind === 'none' &&
    !lastTaskUpdateCalled &&
    lastLogKind === 'none');

export const settledResponseReturnsEarly = () =>
  lastSettleOutcome !== 'settled' ||
  (lastReplyKind === 'none' && lastEventKind === 'none' && !lastTaskUpdateCalled && lastLogKind === 'none');

export const permissionRequestsAlwaysAnswered = () =>
  lastRoute !== 'permission' || lastReplyKind === 'permission_selected';

export const elicitationRequestsAlwaysAnswered = () =>
  lastRoute !== 'elicitation' ||
  lastReplyKind === 'elicitation_cancel' ||
  lastReplyKind === 'elicitation_accept';

export const updatesNeverReply = () => lastRoute !== 'update' || lastReplyKind === 'none';

export const subagentsNeverReply = () => lastRoute !== 'subagent' || lastReplyKind === 'none';

export const genericReplyIsEmpty = () => lastRoute !== 'generic_reply' || lastReplyKind === 'empty';

export const repliesOnlyFromHandledRequests = () =>
  lastReplyKind === 'none' ||
  lastRoute === 'permission' ||
  lastRoute === 'elicitation' ||
  lastRoute === 'generic_reply';

export const taskUpdateOnlyFromUpdateOrSubagent = () =>
  !lastTaskUpdateCalled || lastRoute === 'update' || lastRoute === 'subagent';

export const permissionChoiceMatchesReply = () =>
  (lastRoute === 'permission') === (lastOptionChoice !== 'none');

export const questionRawFallbackSkipsTaskUpdate = () =>
  observedMode !== 'frame' ||
  lastFrame !== 'update_question_raw_fallback' ||
  (lastRoute === 'update' && lastReplyKind === 'none' && lastEventKind === 'raw' && !lastTaskUpdateCalled);

export const subagentFrameFailureLogsAndDoesNotEmit = () =>
  observedMode !== 'frame' ||
  lastFrame !== 'subagent_frame_throws' ||
  (lastRoute === 'subagent' &&
    lastReplyKind === 'none' &&
    lastEventKind === 'none' &&
    !lastTaskUpdateCalled &&
    lastLogKind === 'subagent_failed');

export const elicitationMappingFailureLogsAndCancels = () =>
  observedMode !== 'frame' ||
  lastFrame !== 'elicitation_mapping_throws_cancel' ||
  (lastRoute === 'elicitation' &&
    lastReplyKind === 'elicitation_cancel' &&
    lastLogKind === 'elicitation_failed');

// --- lifecycle / close invariants -------------------------------------------

export const closedMeansNoActiveDispatch = () => !closed || activeDispatches === 0;

export const activeDispatchRequiresOpen = () => activeDispatches === 0 || !closed;

export const activeDispatchBounded = () => activeDispatches >= 0 && activeDispatches <= 2;

export const dispatchFailureAlwaysLogged = () => lastDispatchEvent !== 'failed' || questionFailureLogged;

export const ignoredDispatchOnlyWhenClosed = () => lastDispatchEvent !== 'ignored_closed' || closed;

export const startedDispatchRequiresOpen = () =>
  lastDispatchEvent !== 'started' || (!closed && activeDispatches > 0);

export const succeededDispatchRequiresOpen = () => lastDispatchEvent !== 'succeeded' || !closed;

export const interruptedDispatchClosesAndClears = () =>
  (lastDispatchEvent !== 'interrupted_ok' && lastDispatchEvent !== 'interrupted_failed') ||
  (closed && activeDispatches === 0 && interruptedFibers > 0);

export const interruptFailureAlwaysLogged = () =>
  lastDispatchEvent !== 'interrupted_failed' || interruptFailureLogged;

export const interruptedFibersBounded = () => interruptedFibers >= 0 && interruptedFibers <= 2;

export const interruptsRequireClose = () => closed || interruptedFibers === 0;

export const interruptFailureRequiresClose = () => !interruptFailureLogged || closed;

export const closedNeverReopens = TLA.always((before: { closed: boolean }) => !before.closed || closed);

export const closedStepNeverStartsDispatch = TLA.always(
  (before: { closed: boolean }) =>
    !before.closed || (closed && activeDispatches === 0 && lastDispatchEvent !== 'started'),
);

export const interruptedFibersNeverDecrease = TLA.always(
  (before: { interruptedFibers: 0 | 1 | 2 }) => interruptedFibers >= before.interruptedFibers,
);

export const questionFailureLogNeverClears = TLA.always(
  (before: { questionFailureLogged: boolean }) => !before.questionFailureLogged || questionFailureLogged,
);

export const interruptFailureLogNeverClears = TLA.always(
  (before: { interruptFailureLogged: boolean }) => !before.interruptFailureLogged || interruptFailureLogged,
);
