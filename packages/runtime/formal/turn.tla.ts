/**
 * MODELED + DIRECT turn-id allocation helper — mirrors
 * `packages/runtime/src/sessions/session/turn.ts` (`createTurnRunner`: `start`,
 * `returnedStarted.run` finalize/settle, `bindAttention` onRequest,
 * `releaseDeadRequests`, `abort`) and the prompt validation gate in
 * `turn-methods.ts`/`guards.ts` (`assertPromptable`). Direct import of
 * `turn.ts` is blocked: it imports `effect`, whose bundled sources exceed
 * TLA-ts's program-size limit; Effect fibers, the router, and processes are
 * abstracted. The restart turn-id slice directly exercises
 * `src/sessions/session/turn-id.ts` (`createTurnIdAllocator`,
 * `parseTurnSequence`, `formatTurnId`) over a restored persisted-log maximum.
 *
 * State: `sessionState` (`idle|working|blocked|cancelled|errored`),
 * `generation`, `starts`, `turnCounter`, `liveTurn`, `activeTurns`,
 * `validations`, `request`, `attention`, `reqCounter`, `aborted`,
 * `lastSettle`/`lastSettleSurvivor`, plus restart allocation state
 * `restoredLogMax`, `restoredSequence`, `restoredAllocations`,
 * `turnIdChecksHold`.
 * Bounds: at most 2 turn starts (`turnCounter` 0..2, `starts` 0..2, generation
 * 1..3), at most 2 overlapping active turns, at most 1 outstanding attention
 * request, at most 2 raised requests ids, stop reasons end_turn/cancelled/error,
 * behaviour blocking/turn-ending, prompt options with/without a model check;
 * restored persisted maximum 0..2 and at most 2 post-restore allocations.
 * Properties: at most one active turn per session (single-turn lock); generation
 * equals 1 + starts; pending attention matches the outstanding request; working
 * implies a live turn; `endedState` maps stop reason/surviving question exactly;
 * a turn-ending request survives settlement; abort only while a turn is live and
 * blocks a blocked session's resume; a blocked session always has a question or
 * an aborted live turn; restored turn ids strictly advance past the persisted
 * maximum and never reuse a restored id (allocation uses the real helper).
 * Assumption: `promptSync` is the synchronous path (no model option); the
 * `validateModelPrompt` action models the async `await models.assertKnown` in
 * `turn-methods.ts` that yields between `assertPromptable` and `turns.start`;
 * `startFromValidation` mirrors the post-validation promptable/idle re-check;
 * `restoreTurnSequence` runs before post-restore allocations (restart boundary).
 * Exclusions: recall beforeRun, handle pool, Effect interrupt grace, attention
 * router/policy/store/bus details, error cleanup logs, log decoding.
 */

import { createTurnIdAllocator, formatTurnId, parseTurnSequence } from '../src/sessions/session/turn-id.ts';

type SessionState = 'idle' | 'working' | 'blocked' | 'cancelled' | 'errored';
type StopReason = 'end_turn' | 'cancelled' | 'error';
type Behaviour = 'blocking' | 'turn-ending';
type TurnFinalize = 'live' | 'orphan';
type ReqId = 1 | 2;
type Request = { id: ReqId; behaviour: Behaviour };
type LoggedMax = 0 | 1 | 2;
type TurnSeq = 0 | 1 | 2 | 3;

let sessionState: SessionState = 'idle';
let generation: 1 | 2 | 3 = 1;
let starts: 0 | 1 | 2 = 0;
let turnCounter: 0 | 1 | 2 = 0;
let liveTurn: 0 | 1 | 2 = 0;
let activeTurns: 0 | 1 | 2 = 0;
let validations: 0 | 1 | 2 = 0;
let request: Request | 'none' = 'none';
let attention = false;
let reqCounter: 0 | 1 | 2 = 0;
let aborted = false;
let lastSettle: StopReason | 'none' = 'none';
let lastSettleSurvivor = false;
let restoredLogMax: LoggedMax = 0;
let restoredSequence: TurnSeq = 0;
let restoredAllocations: 0 | 1 | 2 = 0;
let turnIdChecksHold = true;

const promptable = (): boolean =>
  sessionState !== 'working' && !(sessionState === 'blocked' && liveTurn !== 0);

const startTurnNow = (): void => {
  const nextCounter = (turnCounter + 1) as 0 | 1 | 2;
  turnCounter = nextCounter;
  generation = (generation + 1) as 1 | 2 | 3;
  starts = (starts + 1) as 0 | 1 | 2;
  liveTurn = nextCounter;
  activeTurns = (activeTurns + 1) as 0 | 1 | 2;
  sessionState = 'working';
  aborted = false;
  lastSettle = 'none';
  lastSettleSurvivor = false;
};

export const promptSync = () => {
  if (!promptable() || starts >= 2 || activeTurns >= 2 || turnCounter >= 2) return;
  startTurnNow();
};

export const validateModelPrompt = () => {
  if (!promptable() || validations >= 2) return;
  validations = (validations + 1) as 0 | 1 | 2;
  lastSettle = 'none';
  lastSettleSurvivor = false;
};

export const startFromValidation = () => {
  if (validations === 0 || !promptable() || starts >= 2 || activeTurns >= 2 || turnCounter >= 2) return;
  validations = (validations - 1) as 0 | 1 | 2;
  startTurnNow();
};

export const finalizeTurn = (which: TurnFinalize, stopReason: StopReason) => {
  if (which === 'live') {
    if (liveTurn === 0 || activeTurns === 0) return;
  } else if (activeTurns <= (liveTurn === 0 ? 0 : 1)) {
    return;
  }
  const surviving = request !== 'none' && request.behaviour === 'turn-ending';
  if (!surviving) {
    request = 'none';
    attention = false;
  }
  if (which === 'live') {
    liveTurn = 0;
    aborted = false;
  }
  activeTurns = (activeTurns - 1) as 0 | 1 | 2;
  if (stopReason === 'cancelled') {
    sessionState = 'cancelled';
  } else if (stopReason === 'error') {
    sessionState = 'errored';
  } else {
    sessionState = surviving ? 'blocked' : 'idle';
  }
  lastSettle = stopReason;
  lastSettleSurvivor = surviving;
};

export const raiseRequest = (behaviour: Behaviour, bypass: boolean) => {
  if (liveTurn === 0 || reqCounter >= 2 || request !== 'none') return;
  const nextCounter = (reqCounter + 1) as 1 | 2;
  reqCounter = nextCounter;
  lastSettle = 'none';
  lastSettleSurvivor = false;
  if (bypass) return;
  request = { id: nextCounter, behaviour };
  attention = true;
  if (behaviour === 'blocking' && sessionState !== 'blocked') {
    sessionState = 'blocked';
  }
};

export const answerRequest = () => {
  if (request === 'none') return;
  const behaviour = request.behaviour;
  request = 'none';
  attention = false;
  if (behaviour === 'turn-ending') {
    if (liveTurn === 0 && sessionState === 'blocked') {
      sessionState = 'idle';
    }
  } else if (sessionState === 'blocked' && !aborted) {
    sessionState = 'working';
  }
  lastSettle = 'none';
  lastSettleSurvivor = false;
};

export const abortTurn = () => {
  if (liveTurn === 0 || aborted) return;
  aborted = true;
};

export const restoreTurnSequence = (loggedMax: LoggedMax) => {
  if (restoredAllocations !== 0) return;
  restoredLogMax = loggedMax;
  restoredSequence = loggedMax;
};

export const allocateRestoredTurnId = () => {
  if (restoredAllocations >= 2 || restoredSequence >= 3) return;
  const allocator = createTurnIdAllocator(restoredSequence);
  const id = allocator.next();
  const expected = formatTurnId(restoredSequence + 1);
  const parsed = parseTurnSequence(id);
  if (id !== expected || parsed === null || parsed !== restoredSequence + 1) {
    turnIdChecksHold = false;
    return;
  }
  restoredSequence = parsed as TurnSeq;
  restoredAllocations = (restoredAllocations + 1) as 0 | 1 | 2;
};

export const restoredTurnIdsNeverReused = () =>
  turnIdChecksHold &&
  restoredSequence === restoredLogMax + restoredAllocations &&
  (restoredAllocations === 0 || restoredSequence > restoredLogMax);

const expectedEndedState = (reason: StopReason, survivor: boolean): SessionState => {
  if (reason === 'cancelled') return 'cancelled';
  if (reason === 'error') return 'errored';
  return survivor ? 'blocked' : 'idle';
};

export const singleTurnLock = () => activeTurns <= 1;

export const generationMatchesStarts = () => generation === starts + 1;

export const attentionMatchesRequest = () => attention === (request !== 'none');

export const workingImpliesLiveTurn = () => sessionState !== 'working' || liveTurn !== 0;

export const activeTurnHasLiveWhenRunning = () => liveTurn === 0 || activeTurns > 0;

export const abortedImpliesLiveTurn = () => !aborted || liveTurn !== 0;

export const endedStateMapping = () =>
  lastSettle === 'none' || sessionState === expectedEndedState(lastSettle, lastSettleSurvivor);

export const survivorIsTurnEndingRequest = () =>
  lastSettle === 'none' ||
  !lastSettleSurvivor ||
  (request !== 'none' && request.behaviour === 'turn-ending' && attention);

export const blockedImpliesQuestionOrAborted = () =>
  sessionState !== 'blocked' || attention || (liveTurn !== 0 && aborted);
