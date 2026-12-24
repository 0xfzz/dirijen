/**
 * DIRECT — exercises `packages/protocol/src/contract/state.ts`
 * (`HARNESS_STATES`, `REPORTED_STATES`, `isHarnessState`, `isReportedState`).
 *
 * State: `probe` selects one candidate state string to classify.
 * Bounds: 8 harness states + 5 non-member strings; no number/array bounds.
 * No constraints or symmetry reductions.
 * Exclusions: lifecycle transitions that consume these states (verified in
 * `packages/runtime/formal/fsm.tla.ts`), wire decoding of full session records.
 */
import {
  HARNESS_STATES,
  type HarnessState,
  isHarnessState,
  isReportedState,
  REPORTED_STATES,
  type ReportedState,
} from '../src/contract/state.ts';

const EXPECTED_HARNESS: readonly HarnessState[] = [
  'starting',
  'idle',
  'working',
  'blocked',
  'cancelled',
  'exited',
  'errored',
  'unknown',
];

const EXPECTED_REPORTED: readonly ReportedState[] = ['idle', 'working', 'blocked', 'unknown'];

const CORE_ONLY_STATES: readonly HarnessState[] = ['starting', 'cancelled', 'exited', 'errored'];

type Probe = HarnessState | 'paused' | 'done' | '' | 'idle ' | 'Starting';

let probe: Probe = 'starting';

export const chooseProbe = (next: Probe) => {
  probe = next;
};

function sameList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function contains(list: readonly string[], value: string): boolean {
  for (const item of list) {
    if (item === value) return true;
  }
  return false;
}

function occurrences(list: readonly string[], value: string): number {
  let count = 0;
  for (const item of list) {
    if (item === value) count += 1;
  }
  return count;
}

export const harnessVocabularyIsExhaustive = () => {
  const actual: readonly string[] = HARNESS_STATES;
  if (!sameList(actual, EXPECTED_HARNESS)) return false;
  for (const expected of EXPECTED_HARNESS) {
    if (!isHarnessState(expected)) return false;
    if (occurrences(actual, expected) !== 1) return false;
  }
  return actual.length === EXPECTED_HARNESS.length;
};

export const reportedVocabularyIsSubsetOfHarness = () => {
  if (!sameList(REPORTED_STATES, EXPECTED_REPORTED)) return false;
  for (const reported of EXPECTED_REPORTED) {
    if (!isReportedState(reported)) return false;
    if (!isHarnessState(reported)) return false;
    if (occurrences(HARNESS_STATES, reported) !== 1) return false;
  }
  for (const coreOnly of CORE_ONLY_STATES) {
    if (!isHarnessState(coreOnly)) return false;
    if (isReportedState(coreOnly)) return false;
  }
  return true;
};

export const harnessProbeClassificationMatchesVocabulary = () =>
  isHarnessState(probe) === contains(EXPECTED_HARNESS, probe);

export const reportedProbeClassificationMatchesVocabulary = () =>
  isReportedState(probe) === contains(EXPECTED_REPORTED, probe);

export const unknownAndNonStringValuesRejected = () =>
  !isHarnessState('paused') &&
  !isHarnessState('done') &&
  !isHarnessState('idle ') &&
  !isHarnessState('Starting') &&
  !isReportedState('starting') &&
  !isReportedState('exited') &&
  !isHarnessState(undefined) &&
  !isHarnessState(null) &&
  !isHarnessState(0) &&
  !isHarnessState(true) &&
  !isHarnessState({}) &&
  !isHarnessState([]) &&
  !isReportedState(undefined) &&
  !isReportedState(null) &&
  !isReportedState(0) &&
  !isReportedState({});

export const reportedVocabularyNeverIncludesCoreOnlyStates = () => {
  for (const state of CORE_ONLY_STATES) {
    if (isReportedState(state)) return false;
  }
  return true;
};
