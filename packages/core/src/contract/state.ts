/**
 * The harness lifecycle vocabulary (ch. 8 §8.3.2, ch. 9 §9.4).
 *
 * `idle | working | blocked | unknown` is what an *adapter* reports
 * (ch. 8 §8.3.2). The wider set is what the *core* tracks: the extra states are
 * observed by us, not by the harness.
 */
export type HarnessState =
  | 'starting'
  | 'idle'
  | 'working'
  | 'blocked'
  | 'cancelled'
  | 'exited'
  | 'errored'
  | 'unknown';

/** The subset an adapter may report about itself. */
export type ReportedState = 'idle' | 'working' | 'blocked' | 'unknown';

export const HARNESS_STATES = [
  'starting',
  'idle',
  'working',
  'blocked',
  'cancelled',
  'exited',
  'errored',
  'unknown',
] as const satisfies readonly HarnessState[];

export const REPORTED_STATES = [
  'idle',
  'working',
  'blocked',
  'unknown',
] as const satisfies readonly ReportedState[];

export const isHarnessState = (v: unknown): v is HarnessState =>
  typeof v === 'string' && (HARNESS_STATES as readonly string[]).includes(v);

export const isReportedState = (v: unknown): v is ReportedState =>
  typeof v === 'string' && (REPORTED_STATES as readonly string[]).includes(v);
