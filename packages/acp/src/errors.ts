/**
 * Leaf tagged errors for ACP JSON-RPC transport and handshake pipelines.
 *
 * The public transport still throws `DirijenError` / `ModelError`; these types
 * make expected failures explicit inside Effect flows and guarantee cleanup
 * paths can distinguish timeout, close, and interruption.
 */

import * as Data from 'effect/Data';

export class AcpRpcTimeoutError extends Data.TaggedError('AcpRpcTimeoutError')<{
  readonly method: string;
  readonly timeoutMs: number;
}> {}

export class AcpRpcClosedError extends Data.TaggedError('AcpRpcClosedError')<{
  readonly method: string;
  readonly reason: string;
}> {}

export class AcpRpcAbortedError extends Data.TaggedError('AcpRpcAbortedError')<{
  readonly method: string;
}> {}

export type AcpRpcError = AcpRpcTimeoutError | AcpRpcClosedError | AcpRpcAbortedError;

export class AcpHandshakeError extends Data.TaggedError('AcpHandshakeError')<{
  readonly phase: string;
  readonly cause: unknown;
}> {}

export class AcpResumeError extends Data.TaggedError('AcpResumeError')<{
  readonly phase: string;
  readonly cause: unknown;
}> {}

export class AcpModelUnsupportedError extends Data.TaggedError('AcpModelUnsupportedError')<{
  readonly model: string;
  readonly cause: unknown;
}> {}

export class AcpModelRejectedError extends Data.TaggedError('AcpModelRejectedError')<{
  readonly model: string;
  readonly cause: unknown;
}> {}

export type AcpHandshakeFailure =
  | AcpHandshakeError
  | AcpResumeError
  | AcpModelUnsupportedError
  | AcpModelRejectedError;
