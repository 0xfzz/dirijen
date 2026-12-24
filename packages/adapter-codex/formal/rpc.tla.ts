/**
 * DIRECT — exercises the pure Codex JSON-RPC frame classifier
 * `packages/adapter-codex/src/rpc-frames-pure.ts` (`classifyRpcMessage`), which
 * `packages/adapter-codex/src/rpc.ts` uses in its stdio dispatch.
 *
 * State: `scenario` selects one representative incoming message.
 * Bounds: literal scenario enum; one message per state.
 * No constraints or symmetry reductions.
 * Exclusions: stdio transport, pending request map, process exit, timeouts.
 *
 * @covers packages/adapter-codex/src/rpc.ts packages/adapter-codex/src/rpc-frames-pure.ts
 */
import { classifyRpcMessage } from '../src/rpc-frames-pure.ts';

type Scenario =
  | 'response_result'
  | 'response_error'
  | 'response_error_default'
  | 'response_id_zero'
  | 'response_string_id'
  | 'server_request'
  | 'notification'
  | 'notification_null_id'
  | 'ignore_no_method'
  | 'ignore_empty'
  | 'ignore_null';

let scenario: Scenario = 'response_result';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

export const rpcRulesHold = () => {
  if (scenario === 'response_result') {
    const a = classifyRpcMessage({ id: 1, result: { ok: true } });
    return a.kind === 'resolve' && a.key === '1' && (a.result as { ok?: boolean }).ok === true;
  }
  if (scenario === 'response_error') {
    const a = classifyRpcMessage({ id: 2, error: { code: -1, message: 'boom' } });
    return a.kind === 'reject' && a.key === '2' && a.message === 'boom';
  }
  if (scenario === 'response_error_default') {
    const a = classifyRpcMessage({ id: 3, error: {} });
    return a.kind === 'reject' && a.message === 'error';
  }
  if (scenario === 'response_id_zero') {
    const a = classifyRpcMessage({ id: 0, result: 'zero' });
    return a.kind === 'resolve' && a.key === '0';
  }
  if (scenario === 'response_string_id') {
    const a = classifyRpcMessage({ id: 'abc', result: 'x' });
    return a.kind === 'resolve' && a.key === 'abc';
  }
  if (scenario === 'server_request') {
    const a = classifyRpcMessage({
      id: 7,
      method: 'item/commandExecution/requestApproval',
      params: { x: 1 },
    });
    return a.kind === 'server_request' && a.id === 7 && a.method === 'item/commandExecution/requestApproval';
  }
  if (scenario === 'notification') {
    const a = classifyRpcMessage({ method: 'turn/completed', params: { turn: {} } });
    return a.kind === 'notification' && a.method === 'turn/completed';
  }
  if (scenario === 'notification_null_id') {
    const a = classifyRpcMessage({ id: null, method: 'turn/started' });
    return a.kind === 'notification' && a.method === 'turn/started';
  }
  if (scenario === 'ignore_no_method') {
    return classifyRpcMessage({ foo: 'bar' }).kind === 'ignore';
  }
  if (scenario === 'ignore_empty') {
    return classifyRpcMessage({}).kind === 'ignore';
  }
  return classifyRpcMessage({ id: null }).kind === 'ignore';
};
