/**
 * Leaf tagged errors for exec session control channels.
 *
 * Kept separate from `exec-session.ts` so Effect pipelines can fail with a
 * closed union while the public adapter edge still throws `DirijenError`.
 */

import * as Data from 'effect/Data';

export class ExecControlTimeoutError extends Data.TaggedError('ExecControlTimeoutError')<{
  readonly harnessName: string;
  readonly label: string;
  readonly timeoutMs: number;
}> {}

export class ExecControlRefusedError extends Data.TaggedError('ExecControlRefusedError')<{
  readonly harnessName: string;
  readonly label: string;
}> {}

export type ExecControlFailure = ExecControlTimeoutError | ExecControlRefusedError;
