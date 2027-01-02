/**
 * DIRECT — exercises the pure failure-to-public-error mappings in
 * `packages/coordination/src/errors/index.ts` (`gitFailureToCoordError`,
 * `brokerFailureToCoordError`).
 *
 * State: `caseId` selects one failure mapping scenario; `caseHolds` records
 * the evaluated outcome of the real mapping function in the action.
 * Bounds: 8 literal failure scenarios; fresh error objects per scenario.
 * Properties: every git failure tag maps to `WORKTREE_UNAVAILABLE` with the
 * cause/command/timeout/limit preserved in the message; broker RPC failures
 * preserve an inner `CoordError` unchanged, wrap other errors as
 * `INVALID_STATE`, connect failures include the cause, timeouts distinguish
 * pre-connect (`method === ''`) from in-flight RPC timeouts, and protocol
 * failures use their reason.
 * Exclusions: Effect `Cause` / thrown fiber plumbing, broker transport calls,
 * exact stack traces.
 */
import {
  type BrokerClientFailure,
  BrokerConnectError,
  BrokerProtocolError,
  BrokerRpcError,
  BrokerTimeoutError,
  brokerFailureToCoordError,
  type GitRunFailure,
  gitFailureToCoordError,
} from '../src/errors/index.ts';
import { CoordError } from '../src/types.ts';

type CaseId =
  | 'git_spawn'
  | 'git_timeout'
  | 'git_output'
  | 'rpc_coord_preserved'
  | 'rpc_other_wrapped'
  | 'connect_failure'
  | 'timeout_before_connect'
  | 'timeout_in_flight'
  | 'protocol_reason';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const codeOf = (error: Error): string => (error instanceof CoordError ? error.code : 'not_coord');

const evaluate = (id: CaseId): boolean => {
  if (id === 'git_spawn') {
    const cause = new Error('spawn ENOENT');
    const failure: GitRunFailure = { _tag: 'GitSpawnError', command: 'git merge a', cause } as GitRunFailure;
    const mapped = gitFailureToCoordError(failure);
    return codeOf(mapped) === 'WORKTREE_UNAVAILABLE' && mapped.message === 'spawn ENOENT';
  }
  if (id === 'git_timeout') {
    const failure: GitRunFailure = {
      _tag: 'GitTimeoutError',
      command: 'merge',
      timeoutMs: 1234,
    } as GitRunFailure;
    const mapped = gitFailureToCoordError(failure);
    return codeOf(mapped) === 'WORKTREE_UNAVAILABLE' && mapped.message === 'git merge timed out after 1234ms';
  }
  if (id === 'git_output') {
    const failure: GitRunFailure = { _tag: 'GitOutputExceededError', limitBytes: 99 } as GitRunFailure;
    const mapped = gitFailureToCoordError(failure);
    return codeOf(mapped) === 'WORKTREE_UNAVAILABLE' && mapped.message === 'git output exceeded 99 bytes';
  }
  if (id === 'rpc_coord_preserved') {
    const inner = new CoordError('INVALID_STATE', 'inner failure');
    const failure: BrokerClientFailure = new BrokerRpcError({ error: inner });
    const mapped = brokerFailureToCoordError(failure);
    return mapped === inner && codeOf(mapped) === 'INVALID_STATE' && mapped.message === 'inner failure';
  }
  if (id === 'rpc_other_wrapped') {
    const failure: BrokerClientFailure = new BrokerRpcError({ error: new Error('socket reset') });
    const mapped = brokerFailureToCoordError(failure);
    return codeOf(mapped) === 'INVALID_STATE' && mapped.message === 'socket reset';
  }
  if (id === 'connect_failure') {
    const failure: BrokerClientFailure = new BrokerConnectError({
      socketPath: '/tmp/coord.sock',
      cause: new Error('ECONNREFUSED'),
    });
    const mapped = brokerFailureToCoordError(failure);
    return (
      codeOf(mapped) === 'INVALID_STATE' &&
      mapped.message === 'failed to connect to coordination broker: ECONNREFUSED'
    );
  }
  if (id === 'timeout_before_connect') {
    const failure: BrokerClientFailure = new BrokerTimeoutError({ method: '', timeoutMs: 500 });
    const mapped = brokerFailureToCoordError(failure);
    return codeOf(mapped) === 'INVALID_STATE' && mapped.message === 'broker connection timed out';
  }
  if (id === 'timeout_in_flight') {
    const failure: BrokerClientFailure = new BrokerTimeoutError({ method: 'ping', timeoutMs: 500 });
    const mapped = brokerFailureToCoordError(failure);
    return codeOf(mapped) === 'INVALID_STATE' && mapped.message === 'broker RPC timed out';
  }
  const failure: BrokerClientFailure = new BrokerProtocolError({
    reason: 'broker returned invalid JSON response',
  });
  const mapped = brokerFailureToCoordError(failure);
  return codeOf(mapped) === 'INVALID_STATE' && mapped.message === 'broker returned invalid JSON response';
};

export const checkErrorCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const errorMappingCasesHold = () => caseId === 'none' || caseHolds;

export const gitFailuresAreWorktreeUnavailable = () =>
  caseId !== 'git_spawn' && caseId !== 'git_timeout' && caseId !== 'git_output'
    ? true
    : codeOf(
        gitFailureToCoordError(
          caseId === 'git_spawn'
            ? ({ _tag: 'GitSpawnError', command: 'x', cause: new Error('e') } as GitRunFailure)
            : caseId === 'git_timeout'
              ? ({ _tag: 'GitTimeoutError', command: 'x', timeoutMs: 1 } as GitRunFailure)
              : ({ _tag: 'GitOutputExceededError', limitBytes: 1 } as GitRunFailure),
        ),
      ) === 'WORKTREE_UNAVAILABLE';
