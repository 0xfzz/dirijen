/**
 * MODELED — mirrors the protobuf step-fold rules in
 * `packages/adapter-agy/src/agy-history.ts` (`messagesFromSteps`): user steps
 * (14) open a user message only when text is non-blank, model steps (15) merge
 * consecutive blocks into one assistant run, tool results (132) attach only to
 * a matching open tool call, and unknown/malformed steps emit nothing. The
 * module imports `@dirijen/platform`/`@dirijen/harness-kit` (SQLite + Node
 * builtins) whose transitive dependencies TLA-ts cannot load, so the fold rules
 * are replicated at the semantic step level.
 *
 * State: emitted message/step counters, assistant run flag, tool-call map entry.
 * Bounds: at most 3 folded steps (matching `rules.tla.ts` history bound).
 * No constraints or symmetry reductions.
 * Exclusions: protobuf byte decoding (`decode`), SQLite reads, JSON parsing of
 * tool input/output payloads, exact timestamps/ids.
 *
 * @covers packages/adapter-agy/src/agy-history.ts
 */
type UserPreset = 'text' | 'blank';
type ModelPreset = 'text' | 'tool' | 'empty';
type ResultPreset = 'match' | 'unmatched';

let stepCount = 0;
let userMessages = 0;
let assistantMessages = 0;
let modelSteps = 0;
let userTextSteps = 0;
let blankUserSteps = 0;
let toolResults = 0;
let resultSteps = 0;
let ignoredSteps = 0;
let assistantOpen = false;
let assistantRunOpenedByModelStep = false;
let callExists = false;
let callStatus: 'none' | 'in_progress' | 'ok' = 'none';
let lastEvent: 'none' | 'user' | 'model' | 'result' | 'ignored' = 'none';
let lastWasBlankUser = false;

export const applyUserStep = (preset: UserPreset) => {
  if (stepCount >= 3) return;
  stepCount += 1;
  lastWasBlankUser = preset === 'blank';
  // Production clears the assistant run before checking for blank text.
  assistantOpen = false;
  assistantRunOpenedByModelStep = false;
  if (preset === 'blank') {
    blankUserSteps += 1;
    ignoredSteps += 1;
    lastEvent = 'ignored';
    return;
  }
  userMessages += 1;
  userTextSteps += 1;
  lastEvent = 'user';
};

export const applyModelStep = (preset: ModelPreset) => {
  if (stepCount >= 3) return;
  stepCount += 1;
  lastWasBlankUser = false;
  modelSteps += 1;
  if (preset === 'empty') {
    ignoredSteps += 1;
    lastEvent = 'ignored';
    return;
  }
  if (!assistantOpen) {
    assistantMessages += 1;
    assistantOpen = true;
    assistantRunOpenedByModelStep = true;
  }
  if (preset === 'tool') {
    callExists = true;
    callStatus = 'in_progress';
  }
  lastEvent = 'model';
};

export const applyToolResultStep = (preset: ResultPreset) => {
  if (stepCount >= 3) return;
  stepCount += 1;
  resultSteps += 1;
  lastWasBlankUser = false;
  if (preset === 'match' && callExists) {
    toolResults += 1;
    callStatus = 'ok';
    lastEvent = 'result';
    return;
  }
  ignoredSteps += 1;
  lastEvent = 'ignored';
};

export const applyUnknownStep = () => {
  if (stepCount >= 3) return;
  stepCount += 1;
  lastWasBlankUser = false;
  ignoredSteps += 1;
  lastEvent = 'ignored';
};

/** Every emitted message came from one step, and coalesced model steps add none. */
export const messageCountBoundedBySteps = () =>
  userMessages + assistantMessages <= stepCount &&
  userMessages <= userTextSteps &&
  assistantMessages <= modelSteps &&
  ignoredSteps <= stepCount;

/** A run of model steps between user turns is ONE assistant message. */
export const assistantMessagesNeverExceedRuns = () =>
  assistantMessages <= userMessages + blankUserSteps + 1 &&
  (assistantMessages === 0 || assistantMessages <= modelSteps);

/** Consecutive model steps keep the same assistant message open. */
export const consecutiveModelStepsMerge = () =>
  !assistantOpen || (assistantMessages > 0 && lastEvent !== 'user');

/** Tool results attach only to an existing call and never flip back to in_progress. */
export const toolResultOnlyAttachesToCall = () =>
  toolResults <= resultSteps &&
  (toolResults === 0 || callExists) &&
  (callStatus !== 'ok' || (callExists && toolResults > 0)) &&
  (!callExists || callStatus !== 'none');

/** Blank user steps close the assistant run without creating a message. */
export const blankUserClosesRunWithoutMessage = () =>
  !lastWasBlankUser || (!assistantOpen && !assistantRunOpenedByModelStep);

/** Ignored/unknown/result steps never create conversation messages. */
export const ignoredStepsEmitNoMessages = () =>
  lastEvent !== 'result' || userMessages + assistantMessages <= stepCount;

export const stepCountBounded = () => stepCount <= 3;
