/**
 * Pure JSON-RPC "lite" frame classification for the Codex app server.
 *
 * Kept free of `@dirijen/exec` transport imports so the framing rules can be
 * exercised directly by `formal/rpc.tla.ts`; `rpc.ts` delegates here.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export type RpcClassified =
  | { kind: 'resolve'; key: string; result: unknown }
  | { kind: 'reject'; key: string; message: string }
  | { kind: 'server_request'; id: string | number; method: string; params: unknown }
  | { kind: 'notification'; method: string; params: unknown }
  | { kind: 'ignore' };

/**
 * Three kinds arrive on the server's stdout:
 *   - a response (has id, no method): result resolves, error rejects;
 *   - a notification (method, no id);
 *   - a server request (method AND id);
 * nothing else is actionable.
 */
export function classifyRpcMessage(message: Record<string, unknown>): RpcClassified {
  const hasId = message['id'] !== undefined && message['id'] !== null;
  if (hasId && typeof message['method'] !== 'string') {
    const key = String(message['id']);
    if (isRecord(message['error'])) {
      return { kind: 'reject', key, message: String(message['error']['message'] ?? 'error') };
    }
    return { kind: 'resolve', key, result: message['result'] };
  }
  if (typeof message['method'] !== 'string') return { kind: 'ignore' };
  if (hasId) {
    return {
      kind: 'server_request',
      id: message['id'] as string | number,
      method: message['method'],
      params: message['params'],
    };
  }
  return { kind: 'notification', method: message['method'], params: message['params'] };
}
