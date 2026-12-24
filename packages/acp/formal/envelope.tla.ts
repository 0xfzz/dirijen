/**
 * DIRECT — exercises `packages/acp/src/transport/envelope.ts`
 * (`decodeRpcMessage`, `decodeRpcEnvelope`, `decodeRpcResponse`).
 *
 * State: `rawCase` selects one representative JSON-RPC line.
 * Bounds: 9 representative lines, including malformed and discriminant-violating frames.
 * No constraints or symmetry reductions.
 * Exclusions: transport framing, RPC method dispatch.
 */
import { decodeRpcEnvelope, decodeRpcMessage, decodeRpcResponse } from '../src/transport/envelope.ts';

type RawCase =
  | 'request'
  | 'notification'
  | 'success_response'
  | 'error_response'
  | 'request_with_result'
  | 'notification_with_id'
  | 'bad_json'
  | 'null_value'
  | 'bad_version';

let rawCase: RawCase = 'request';

export const chooseCase = (next: RawCase) => {
  rawCase = next;
};

const rawFor = (kind: RawCase): string => {
  if (kind === 'request')
    return JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: {} });
  if (kind === 'notification')
    return JSON.stringify({ jsonrpc: '2.0', method: 'session/prompt', params: {} });
  if (kind === 'success_response') return JSON.stringify({ jsonrpc: '2.0', id: 'r1', result: { ok: true } });
  if (kind === 'error_response') {
    return JSON.stringify({ jsonrpc: '2.0', id: 'r1', error: { code: -32600, message: 'bad' } });
  }
  if (kind === 'request_with_result') {
    return JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'm', result: {} });
  }
  if (kind === 'notification_with_id')
    return JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'm', params: {} });
  if (kind === 'bad_json') return '{"jsonrpc":';
  if (kind === 'null_value') return 'null';
  return JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'm' });
};

export const malformedFramesYieldUndefined = () => {
  if (
    rawCase !== 'request_with_result' &&
    rawCase !== 'bad_json' &&
    rawCase !== 'null_value' &&
    rawCase !== 'bad_version'
  ) {
    return true;
  }
  return decodeRpcMessage(rawFor(rawCase)) === undefined;
};

export const validFramesDecode = () => {
  const decoded = decodeRpcMessage(rawFor(rawCase));
  if (rawCase === 'request' || rawCase === 'notification_with_id') {
    return decoded !== undefined && 'method' in decoded && 'id' in decoded;
  }
  if (rawCase === 'notification') {
    return decoded !== undefined && 'method' in decoded && !('id' in decoded);
  }
  if (rawCase === 'success_response') {
    return (
      decoded !== undefined &&
      !('method' in decoded) &&
      'id' in decoded &&
      'result' in decoded &&
      !('error' in decoded)
    );
  }
  if (rawCase === 'error_response') {
    return (
      decoded !== undefined &&
      !('method' in decoded) &&
      'id' in decoded &&
      'error' in decoded &&
      !('result' in decoded)
    );
  }
  return true;
};

export const responseDecoderRejectsRequests = () =>
  decodeRpcResponse({ jsonrpc: '2.0', id: 1, method: 'm' }) === undefined &&
  decodeRpcResponse({ jsonrpc: '2.0', id: 'r1', result: {} }) !== undefined &&
  decodeRpcResponse({
    jsonrpc: '2.0',
    id: 'r1',
    error: { code: -32600, message: 'bad' },
  }) !== undefined;

export const envelopeDecoderHandlesPrimitives = () =>
  decodeRpcEnvelope(null) === undefined &&
  decodeRpcEnvelope('x') === undefined &&
  decodeRpcEnvelope([{ jsonrpc: '2.0' }]) === undefined;
