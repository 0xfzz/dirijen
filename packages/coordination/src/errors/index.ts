/**
 * Leaf tagged-error definitions for coordination subprocess and broker IPC
 * pipelines. Converted to `CoordError` at public edges so callers keep one
 * stable error contract.
 */

import { errorMessage } from '@dirijen/protocol';
import * as Data from 'effect/Data';
import { CoordError } from '../types.ts';

export type CommitRejectionReason =
  | 'identity_missing'
  | 'signing_failed'
  | 'hook_failed'
  | 'hooks_modified'
  | 'commit_failed'
  | 'rollback_failed';

/** A commit the host would not or could not make; the checkout is left as it was. */
export class CommitRejectedError extends CoordError {
  readonly reason: CommitRejectionReason;

  constructor(reason: CommitRejectionReason, message: string, hint?: string) {
    super('COMMIT_REJECTED', message, hint);
    this.name = 'CommitRejectedError';
    this.reason = reason;
  }
}

export class GitSpawnError extends Data.TaggedError('GitSpawnError')<{
  readonly command: string;
  readonly cause: unknown;
}> {}

export class GitTimeoutError extends Data.TaggedError('GitTimeoutError')<{
  readonly command: string;
  readonly timeoutMs: number;
}> {}

export class GitOutputExceededError extends Data.TaggedError('GitOutputExceededError')<{
  readonly limitBytes: number;
}> {}

export type GitRunFailure = GitSpawnError | GitTimeoutError | GitOutputExceededError;

export function gitFailureToCoordError(error: GitRunFailure): Error {
  switch (error._tag) {
    case 'GitSpawnError':
      return new CoordError('WORKTREE_UNAVAILABLE', errorMessage(error.cause));
    case 'GitTimeoutError':
      return new CoordError(
        'WORKTREE_UNAVAILABLE',
        `git ${error.command} timed out after ${error.timeoutMs}ms`,
      );
    case 'GitOutputExceededError':
      return new CoordError('WORKTREE_UNAVAILABLE', `git output exceeded ${error.limitBytes} bytes`);
  }
}

export class BrokerConnectError extends Data.TaggedError('BrokerConnectError')<{
  readonly socketPath: string;
  readonly cause: unknown;
}> {}

export class BrokerTimeoutError extends Data.TaggedError('BrokerTimeoutError')<{
  readonly method: string;
  readonly timeoutMs: number;
}> {}

export class BrokerProtocolError extends Data.TaggedError('BrokerProtocolError')<{
  readonly reason: string;
}> {}

export class BrokerRpcError extends Data.TaggedError('BrokerRpcError')<{
  readonly error: Error;
}> {}

export type BrokerClientFailure =
  | BrokerConnectError
  | BrokerTimeoutError
  | BrokerProtocolError
  | BrokerRpcError;

/** Convert a broker client failure to the stable public `CoordError` contract. */
export function brokerFailureToCoordError(error: BrokerClientFailure): Error {
  switch (error._tag) {
    case 'BrokerRpcError':
      if (error.error instanceof CoordError) return error.error;
      return new CoordError('INVALID_STATE', error.error.message);
    case 'BrokerConnectError':
      return new CoordError(
        'INVALID_STATE',
        `failed to connect to coordination broker: ${errorMessage(error.cause)}`,
      );
    case 'BrokerTimeoutError':
      return new CoordError(
        'INVALID_STATE',
        error.method === '' ? 'broker connection timed out' : 'broker RPC timed out',
      );
    case 'BrokerProtocolError':
      return new CoordError('INVALID_STATE', error.reason);
  }
}
