/**
 * MODELED — mirrors the one-shot exec transport in
 * `packages/exec/src/transport/exec.ts` (`runExec`: spawn, line loop,
 * `sawTurnEnd`, `finally` child.stop, exit-code classification, and
 * `keepStdinOpen` closing stdin on turn end or cleanup) plus the core cleanup
 * contract of `spawnExecChild`. Production imports Node/platform streams that
 * TLA-ts cannot load, so the lifecycle is abstracted. Covers the shared
 * one-shot path used by every exec-spec wrapper.
 *
 * State: `phase`, `keepStdinOpen`, `sawTurnEnd`, `stdinEnded`, `exitCode`,
 * `emittedError`, `synthesizedReason`, `childStops`.
 * Bounds: one run; keep stdin open vs closed; EOF exit 0/1; abort throw;
 * turn.completed seen or not.
 * No constraints or symmetry reductions.
 * Properties: every terminal path stops the child exactly once; a run that saw
 * `turn.completed` synthesizes no extra completion; EOF without a turn end maps
 * exit 0 to clean end_turn and nonzero to error + error turn.completed; abort
 * still stops the child; stdin is closed when required (non-kept at start, kept
 * on turn.completed or terminal cleanup); terminal never reopens.
 * Exclusions: actual stdio/line parsing, `safeMapLine` error wrapping
 * (`compile-rules.tla.ts` models the rule engine), process-tree stop
 * escalation, stderr drain timing, attachment temp files.
 */
import { TLA } from 'tla-ts';

type Phase = 'idle' | 'running' | 'completed' | 'failed';

let phase: Phase = 'idle';
let keepStdinOpen = false;
let sawTurnEnd = false;
let stdinEnded = false;
let exitCode: 0 | 1 = 0;
let emittedError = false;
let synthesizedReason: 'none' | 'end_turn' | 'error' = 'none';
let childStops: 0 | 1 = 0;

export const startRun = (stdinMode: 'closed' | 'kept_open') => {
  if (phase !== 'idle') return;
  phase = 'running';
  keepStdinOpen = stdinMode === 'kept_open';
  sawTurnEnd = false;
  stdinEnded = !keepStdinOpen;
  exitCode = 0;
  emittedError = false;
  synthesizedReason = 'none';
  childStops = 0;
};

export const receiveTurnCompleted = () => {
  if (phase !== 'running') return;
  sawTurnEnd = true;
  if (keepStdinOpen) stdinEnded = true;
};

export const streamEndsAtEof = (code: 0 | 1) => {
  if (phase !== 'running') return;
  phase = 'completed';
  childStops = 1;
  stdinEnded = true;
  exitCode = code;
  if (!sawTurnEnd) {
    emittedError = code !== 0;
    synthesizedReason = code === 0 ? 'end_turn' : 'error';
  }
};

export const streamAborts = () => {
  if (phase !== 'running') return;
  phase = 'failed';
  childStops = 1;
  stdinEnded = true;
};

export const terminalStoppedChildOnce = () =>
  phase === 'completed' || phase === 'failed' ? childStops === 1 : childStops === 0;

export const sawTurnEndSuppressesSyntheticCompletion = () => !sawTurnEnd || synthesizedReason === 'none';

export const nonzeroExitWithoutTurnEndIsError = () => {
  if (phase !== 'completed' || sawTurnEnd) return true;
  return exitCode === 1
    ? emittedError && synthesizedReason === 'error'
    : !emittedError && synthesizedReason === 'end_turn';
};

export const abortStillStopsChild = () => phase !== 'failed' || childStops === 1;

export const keptStdinClosesOnTurnEnd = () => !(keepStdinOpen && sawTurnEnd) || stdinEnded;

export const nonKeptStdinClosesAtStart = () => phase === 'idle' || keepStdinOpen || stdinEnded;

export const runningImpliesChildNotStopped = () => phase !== 'running' || childStops === 0;

export const terminalNeverReopens = TLA.always((before: { phase: Phase }) =>
  before.phase !== 'completed' && before.phase !== 'failed' ? true : phase === before.phase,
);

export const phaseStepRules = TLA.always((before: { phase: Phase }) => {
  if (before.phase === 'idle') return phase === 'idle' || phase === 'running';
  if (before.phase === 'running') return phase === 'running' || phase === 'completed' || phase === 'failed';
  return phase === before.phase;
});
