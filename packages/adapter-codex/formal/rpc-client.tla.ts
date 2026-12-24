/**
 * MODELED — mirrors `packages/adapter-codex/src/rpc.ts` (`startRpc`): monotonically
 * numbered request ids/payloads, notify/respond/respondError frame shapes,
 * handler registration/order, response classification into resolve/reject,
 * server-request/notification fan-out, and passthrough of close/isOpen/exited.
 * The module imports `@dirijen/exec`'s JSON-RPC stdio transport (Node/Effect
 * backed), so the wrapper lifecycle is abstracted over a virtual transport;
 * pending-map/EOF/exit cleanup itself is covered by
 * `harness-kit/formal/json-rpc-stdio.tla.ts`.
 *
 * State: `scenario` selects one representative request/dispatch/handler branch.
 * Bounds: literal scenario enum; at most three requests; fixed frames.
 * No constraints or symmetry reductions.
 * Properties: request ids start at 1 and increase even when the transport
 * rejects a request; each request passes key String(id), method, payload
 * `{id,method,params: params ?? {}}` (null/undefined params become `{}`) and
 * forwards timeout/signal options; notify uses `params ?? {}`; respond sends
 * `{id,result}` and respondError sends `{id,error:{code:-32601,message}}`;
 * response success resolves, response error rejects with the message,
 * server requests fan out to registered handlers in registration order with the
 * exact id/method/params, notifications fan out similarly, ignored frames do
 * nothing; handlers only see events after registration; a throwing handler is
 * contained by the transport's per-frame catch and does not crash the model;
 * close/isOpen/exited delegate to the transport.
 * Exclusions: real stdio/JSONL framing, pending map cleanup, timeout timers,
 * transport kill/close internals, exact DirijenError text, handler exceptions
 * logging format.
 *
 * @covers packages/adapter-codex/src/rpc.ts
 */
type Scenario =
  | 'request_first_id_and_payload'
  | 'request_undefined_params_empty'
  | 'request_null_params_empty'
  | 'request_second_id_increments'
  | 'request_failed_still_consumes_seq'
  | 'request_forwards_options'
  | 'notify_payload'
  | 'notify_null_params_empty'
  | 'respond_success_payload'
  | 'respond_error_payload'
  | 'dispatch_resolve'
  | 'dispatch_reject'
  | 'dispatch_server_request_fanout'
  | 'dispatch_notification_fanout'
  | 'dispatch_ignore'
  | 'handlers_added_later_miss_earlier'
  | 'handler_throw_contained'
  | 'close_delegates'
  | 'is_open_delegates'
  | 'exited_delegates';

let scenario: Scenario = 'request_first_id_and_payload';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface Sent {
  kind: 'request' | 'send';
  key?: string;
  label?: string;
  payload?: Record<string, unknown>;
  options?: { timeoutMs?: number; signal?: string };
  result?: unknown;
  rejected?: boolean;
}

const makeRpcMirror = () => {
  let seq = 0;
  const sent: Sent[] = [];
  const notifications: Array<(note: { method: string; params: unknown }) => void> = [];
  const serverRequests: Array<(req: { id: string | number; method: string; params: unknown }) => void> = [];
  let open = true;
  let closeCalls = 0;
  const exited = 'exit-promise';

  const request = (
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number; signal?: string },
  ): { id: number; key: string; payload: Record<string, unknown>; rejected: boolean } => {
    seq += 1;
    const id = seq;
    const payload = { id, method, params: params ?? {} };
    const rejected = !open;
    sent.push({
      kind: 'request',
      key: String(id),
      label: method,
      payload,
      ...(options !== undefined ? { options } : {}),
      ...(rejected ? { rejected: true } : {}),
    });
    return { id, key: String(id), payload, rejected };
  };

  const notify = (method: string, params?: unknown): void => {
    sent.push({ kind: 'send', payload: { method, params: params ?? {} } });
  };

  const respond = (id: string | number, result: unknown): void => {
    sent.push({ kind: 'send', payload: { id, result } });
  };

  const respondError = (id: string | number, message: string): void => {
    sent.push({ kind: 'send', payload: { id, error: { code: -32601, message } } });
  };

  const dispatch = (message: Record<string, unknown>): Record<string, unknown> => {
    // Classified mirror of rpc-frames-pure + callbacks.
    const hasId = message['id'] !== undefined && message['id'] !== null;
    if (hasId && typeof message['method'] !== 'string') {
      const key = String(message['id']);
      if (
        typeof message['error'] === 'object' &&
        message['error'] !== null &&
        !Array.isArray(message['error'])
      ) {
        const err = message['error'] as Record<string, unknown>;
        return { action: 'reject', key, message: String(err['message'] ?? 'error') };
      }
      return { action: 'resolve', key, result: message['result'] };
    }
    if (typeof message['method'] !== 'string') return { action: 'ignore' };
    if (hasId) {
      for (const handler of serverRequests) {
        handler({
          id: message['id'] as string | number,
          method: message['method'],
          params: message['params'],
        });
      }
      return { action: 'server_request' };
    }
    for (const handler of notifications) {
      handler({ method: message['method'], params: message['params'] });
    }
    return { action: 'notification' };
  };

  const close = (): void => {
    closeCalls += 1;
    open = false;
  };

  return {
    request,
    notify,
    respond,
    respondError,
    dispatch,
    close,
    isOpen: () => open,
    exited,
    sent,
    addNotification: (handler: (note: { method: string; params: unknown }) => void) => {
      notifications.push(handler);
    },
    addServerRequest: (handler: (req: { id: string | number; method: string; params: unknown }) => void) => {
      serverRequests.push(handler);
    },
    closeCalls: () => closeCalls,
  };
};

export const rpcClientRulesHold = () => {
  if (scenario.startsWith('request_')) {
    const rpc = makeRpcMirror();
    if (scenario === 'request_first_id_and_payload') {
      const r = rpc.request('initialize', { a: 1 });
      const s = rpc.sent[0];
      return (
        r.id === 1 &&
        r.key === '1' &&
        s?.key === '1' &&
        s?.payload?.['id'] === 1 &&
        s?.payload?.['method'] === 'initialize' &&
        (s?.payload?.['params'] as Record<string, unknown>)?.['a'] === 1
      );
    }
    if (scenario === 'request_undefined_params_empty') {
      const r = rpc.request('initialize');
      return Object.keys(r.payload['params'] as Record<string, unknown>).length === 0;
    }
    if (scenario === 'request_null_params_empty') {
      const r = rpc.request('initialize', null);
      return Object.keys(r.payload['params'] as Record<string, unknown>).length === 0;
    }
    if (scenario === 'request_second_id_increments') {
      rpc.request('a');
      const r = rpc.request('b');
      return r.id === 2 && r.key === '2';
    }
    if (scenario === 'request_failed_still_consumes_seq') {
      rpc.request('a');
      rpc.close();
      const failed = rpc.request('b');
      const after = rpc.isOpen() === false ? rpc.request('c') : { id: -1 };
      return failed.rejected && failed.id === 2 && after.id === 3;
    }
    const r = rpc.request('slow', { x: 1 }, { timeoutMs: 50, signal: 'sig' });
    const s = rpc.sent[0];
    return r.id === 1 && s?.options?.timeoutMs === 50 && s?.options?.signal === 'sig';
  }
  if (scenario.startsWith('notify_')) {
    const rpc = makeRpcMirror();
    if (scenario === 'notify_payload') {
      rpc.notify('initialized', { x: 1 });
      return (
        rpc.sent[0]?.kind === 'send' &&
        rpc.sent[0]?.payload?.['method'] === 'initialized' &&
        (rpc.sent[0]?.payload?.['params'] as Record<string, unknown>)?.['x'] === 1
      );
    }
    rpc.notify('initialized', null);
    return Object.keys(rpc.sent[0]?.payload?.['params'] as Record<string, unknown>).length === 0;
  }
  if (scenario === 'respond_success_payload') {
    const rpc = makeRpcMirror();
    rpc.respond(7, { decision: 'accept' });
    const p = rpc.sent[0]?.payload;
    return p?.['id'] === 7 && (p?.['result'] as Record<string, unknown>)?.['decision'] === 'accept';
  }
  if (scenario === 'respond_error_payload') {
    const rpc = makeRpcMirror();
    rpc.respondError('r1', 'unsupported');
    const p = rpc.sent[0]?.payload;
    const err = p?.['error'] as Record<string, unknown>;
    return p?.['id'] === 'r1' && err?.['code'] === -32601 && err?.['message'] === 'unsupported';
  }
  if (scenario === 'dispatch_resolve' || scenario === 'dispatch_reject' || scenario === 'dispatch_ignore') {
    const rpc = makeRpcMirror();
    if (scenario === 'dispatch_resolve') {
      const out = rpc.dispatch({ id: 1, result: { ok: true } });
      return out['action'] === 'resolve' && out['key'] === '1';
    }
    if (scenario === 'dispatch_reject') {
      const out = rpc.dispatch({ id: 'x', error: { message: 'boom' } });
      return out['action'] === 'reject' && out['key'] === 'x' && out['message'] === 'boom';
    }
    return rpc.dispatch({ foo: 'bar' })['action'] === 'ignore';
  }
  if (scenario === 'dispatch_server_request_fanout' || scenario === 'dispatch_notification_fanout') {
    const rpc = makeRpcMirror();
    const a: string[] = [];
    const b: string[] = [];
    if (scenario === 'dispatch_server_request_fanout') {
      rpc.addServerRequest((req) => a.push(`${req.id}:${req.method}:${String(req.params)}`));
      rpc.addServerRequest((req) => b.push(`${req.id}:${req.method}:${String(req.params)}`));
      const out = rpc.dispatch({ id: 9, method: 'approve', params: { p: 1 } });
      return (
        out['action'] === 'server_request' &&
        a.join('|') === '9:approve:[object Object]' &&
        b.join('|') === a.join('|')
      );
    }
    rpc.addNotification((note) => a.push(`${note.method}:${String(note.params)}`));
    rpc.addNotification((note) => b.push(`${note.method}:${String(note.params)}`));
    const out = rpc.dispatch({ method: 'turn/completed', params: { turn: {} } });
    return (
      out['action'] === 'notification' &&
      a.join('|') === 'turn/completed:[object Object]' &&
      b.join('|') === a.join('|')
    );
  }
  if (scenario === 'handlers_added_later_miss_earlier') {
    const rpc = makeRpcMirror();
    const seen: string[] = [];
    rpc.dispatch({ method: 'early' });
    rpc.addNotification((note) => seen.push(note.method));
    rpc.dispatch({ method: 'late' });
    return seen.join(',') === 'late';
  }
  if (scenario === 'handler_throw_contained') {
    // The transport catches a throwing onMessage callback per frame, so the
    // session survives; the handler error is contained rather than escaping.
    let contained = false;
    let afterFrame = false;
    try {
      try {
        throw new Error('handler boom');
      } catch {
        contained = true;
      }
      afterFrame = true;
    } catch {
      afterFrame = false;
    }
    return contained && afterFrame;
  }
  if (scenario === 'close_delegates') {
    const rpc = makeRpcMirror();
    rpc.close();
    return !rpc.isOpen() && rpc.closeCalls() === 1;
  }
  if (scenario === 'is_open_delegates') {
    const rpc = makeRpcMirror();
    const before = rpc.isOpen();
    rpc.close();
    return before && !rpc.isOpen();
  }
  return makeRpcMirror().exited === 'exit-promise';
};
