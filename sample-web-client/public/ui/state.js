/** One mutable view-state object, shared by the renderers and the actions. */

export const state = {
  info: null,
  /** AdapterInfo summaries from `adapters.list()` (cheap, no probe). */
  adapters: [],
  /** id -> ProbeResult, filled on demand by `adapters.get()`. */
  probes: new Map(),
  /** adapter id -> models, from `adapters.models()`. Feeds both model pickers. */
  models: new Map(),
  sessions: [],
  /** The sidebar lists live sessions only, unless this is on. */
  showArchived: false,
  currentId: null,
  session: null,
  messages: [],
  attention: [],
  /** Native sessions the harness offers for the selected adapter (the import panel). */
  native: [],
  /** The last transcript JSON rendered — deltas arrive fast, skip no-op renders. */
  lastJson: '',
  es: null,
  refreshTimer: null,
};

/**
 * States in which core accepts a new prompt. `blocked` is included because a
 * turn-ending ask ends its turn: the answer is the next prompt.
 */
export const PROMPTABLE = new Set(['idle', 'done', 'cancelled', 'errored', 'blocked']);

/**
 * States in which a turn is in flight. A prompt sent now waits (`queue`), or is
 * steered into the running turn when the harness can take a steer.
 */
export const RUNNING = new Set(['starting', 'working', 'blocked']);

/** The adapter summary of the open session, from `adapters.list()`. */
export function adapterOfSession(session = state.session) {
  return state.adapters.find((adapter) => adapter.id === session?.adapterId) ?? null;
}

/**
 * Does the open session's harness declare this capability? A control is shown only when
 * the harness says it can do the thing: a button that always fails is noise, and one that
 * quietly does nothing is worse.
 */
export function can(flag) {
  return adapterOfSession()?.capabilities?.[flag] === true;
}
