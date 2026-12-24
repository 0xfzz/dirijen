/**
 * MODELED — mirrors the Pi RPC event state machine in
 * `packages/adapter-pi/src/pi-events.ts` (`createPiEventState`,
 * `resetTurnState`, `eventsFromPiRecord`, `PI_RECORD_MAPPERS`). The module
 * imports `@dirijen/harness-kit`, which transitively loads `node:readline`,
 * unsupported by TLA-ts, so the transition rules are replicated here.
 *
 * State: turn/error flags, stop reason, message error, usage flag, thinking
 * level/levels, last event types, last preset.
 * Bounds: 12 representative Pi record presets; thinking levels `low|high`.
 * No constraints or symmetry reductions.
 * Exclusions: transport/process I/O, exact usage numbers, tool payload mapping.
 */
type Preset =
  | 'none'
  | 'agent_start'
  | 'message_end_aborted'
  | 'message_end_error'
  | 'message_end_usage'
  | 'agent_settled_aborted'
  | 'agent_settled_error'
  | 'auto_retry_end_failed'
  | 'thinking_level_changed'
  | 'silent'
  | 'unknown';

interface PiState {
  turnStarted: boolean;
  emittedErrorInTurn: boolean;
  lastAssistantStopReason: string;
  lastErrorMessage: string;
  lastUsage: boolean;
  thinkingLevel: string;
  availableThinkingLevels: string[];
}

let state: PiState = {
  turnStarted: false,
  emittedErrorInTurn: false,
  lastAssistantStopReason: '',
  lastErrorMessage: '',
  lastUsage: false,
  thinkingLevel: '',
  availableThinkingLevels: ['low', 'high'],
};
let turnStarts = 0;
let turnsSettled = 0;
let lastEventTypes: string[] = [];
let lastStopReason = '';
let lastPreset: Preset = 'none';

const stopReasonFor = (aborted: boolean): string => {
  if (aborted || state.lastAssistantStopReason === 'aborted') return 'cancelled';
  if (state.lastAssistantStopReason === 'error') return 'error';
  if (state.lastAssistantStopReason === 'length') return 'length';
  return 'end_turn';
};

export const applyPreset = (preset: Preset) => {
  if (
    (preset === 'agent_settled_aborted' || preset === 'agent_settled_error') &&
    (!state.turnStarted || turnsSettled >= 1)
  ) {
    return;
  }
  const events: string[] = [];
  const next = { ...state };

  if (preset === 'agent_start') {
    if (!next.turnStarted) {
      next.turnStarted = true;
      events.push('turn.started');
    }
  } else if (preset === 'message_end_aborted') {
    next.lastAssistantStopReason = 'aborted';
    next.lastErrorMessage = 'aborted';
  } else if (preset === 'message_end_error') {
    next.lastAssistantStopReason = 'error';
    next.lastErrorMessage = 'boom';
  } else if (preset === 'message_end_usage') {
    next.lastAssistantStopReason = 'end_turn';
    if (next.lastAssistantStopReason !== 'aborted') {
      next.lastUsage = true;
      events.push('usage');
    }
  } else if (preset === 'agent_settled_aborted') {
    const stopReason = stopReasonFor(true);
    events.push('turn.completed');
    lastStopReason = stopReason;
  } else if (preset === 'agent_settled_error') {
    const stopReason = stopReasonFor(false);
    if (stopReason === 'error' && !next.emittedErrorInTurn) {
      events.push('error');
    }
    events.push('turn.completed');
    lastStopReason = stopReason;
  } else if (preset === 'auto_retry_end_failed') {
    next.emittedErrorInTurn = true;
    events.push('retry');
    events.push('error');
  } else if (preset === 'thinking_level_changed') {
    next.thinkingLevel = 'high';
    if (next.availableThinkingLevels.length > 0) events.push('config');
  } else if (preset === 'unknown') {
    events.push('raw');
  }

  for (const type of events) {
    if (type === 'turn.started') turnStarts += 1;
    if (type === 'turn.completed') turnsSettled += 1;
  }
  lastEventTypes = events;
  lastPreset = preset;
  state = next;
};

export const resetTurn = () => {
  state = {
    ...state,
    turnStarted: false,
    emittedErrorInTurn: false,
    lastAssistantStopReason: '',
    lastErrorMessage: '',
    lastUsage: false,
  };
  turnStarts = 0;
  turnsSettled = 0;
  lastEventTypes = [];
  lastStopReason = '';
  lastPreset = 'none';
};

export const turnStartedAtMostOncePerTurn = () => turnStarts <= 1 && turnsSettled <= 1;

export const turnFlagMatchesCounter = () => state.turnStarted === turnStarts > 0;

export const abortedMessageEmitsNoUsage = () =>
  lastPreset !== 'message_end_aborted' || lastEventTypes.length === 0;

export const silentPresetEmitsNothing = () => lastPreset !== 'silent' || lastEventTypes.length === 0;

export const unknownPresetBecomesRaw = () =>
  lastPreset !== 'unknown' || (lastEventTypes.length === 1 && lastEventTypes[0] === 'raw');

export const abortedSettledReasonIsCancelled = () =>
  lastPreset !== 'agent_settled_aborted' || lastStopReason === 'cancelled';

export const errorSettledReasonIsError = () => {
  if (lastPreset !== 'agent_settled_error') return true;
  const expected =
    state.lastAssistantStopReason === 'aborted'
      ? 'cancelled'
      : state.lastAssistantStopReason === 'error'
        ? 'error'
        : state.lastAssistantStopReason === 'length'
          ? 'length'
          : 'end_turn';
  return lastStopReason === expected;
};

export const thinkingLevelUpdateWithKnownLevelsEmitsConfig = () =>
  lastPreset !== 'thinking_level_changed' ||
  (state.thinkingLevel === 'high' && lastEventTypes[0] === 'config');
