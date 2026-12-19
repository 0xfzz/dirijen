/**
 * Leaf tagged-error definitions for coordination subprocess and broker IPC
 * pipelines. Converted to `CoordError` at public edges so callers keep one
 * stable error contract.
 */

import { Data } from 'effect';
import { CoordError } from './types.ts';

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
      return new CoordError(
        'WORKTREE_UNAVAILABLE',
        error.cause instanceof Error ? error.cause.message : String(error.cause),
      );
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
        `failed to connect to coordination broker: ${
          error.cause instanceof Error ? error.cause.message : String(error.cause)
        }`,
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
