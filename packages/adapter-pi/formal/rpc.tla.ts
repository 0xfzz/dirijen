/**
 * MODELED — mirrors the Pi RPC wrapper and strict LF line framing in
 * `packages/adapter-pi/src/rpc.ts` (`startPiRpc`, response/UI/event dispatch,
 * request id/payload composition, client method delegation, and the
 * `readLfLines` re-export from `@dirijen/harness-kit`). Direct loading is
 * blocked because `@dirijen/harness-kit` and `@dirijen/platform` import
 * `node:readline`/Effect, so the wrapper rules are replicated here over a
 * virtual transport. Pending cleanup/EOF/exit lifecycle itself is covered by
 * `harness-kit/formal/json-rpc-stdio.tla.ts`.
 *
 * State: `scenario` selects one representative wrapper-dispatch, request,
 * delegation, transport-wiring, or line-framing fixture.
 * Bounds: literal scenario enum; request sequences use at most two issues and
 * line fixtures at most three chunks/lines.
 * No constraints or symmetry reductions.
 * Properties: `request` increments a monotonic sequence and passes key
 * `pi-<seq>`, label=type, and payload `{...payload, id, type}` so caller id/type
 * fields are overwritten while other fields survive; `respondUi` forwards the
 * response via transport.send; `onEvent`/`onUiRequest` append handlers and
 * dispatch delivers to every registered handler in order only for their own
 * record class (`response` with nonempty string id resolves unless
 * `success === false`, which rejects with INVALID_STATE and
 * error string or `'error'`; response with missing/empty/nonstring id is
 * ignored and invokes no handlers; `extension_ui_request` reaches only UI
 * handlers; all other types reach only event handlers); `isOpen`/`close`/
 * `exited` delegate to the transport; constructor options forward cwd/env only
 * when present with label `pi rpc`, LF line reader, onMessage, and graceful wait
 * 500ms; `readLfLines` splits only on `\n`, strips one trailing `\r`, yields
 * blank lines and a final unterminated line, works across chunk boundaries, and
 * never splits on U+2028/U+2029 inside JSON strings.
 * Exclusions: real stdio transport, JSON parsing, pending map/EOF/exit
 * cleanup/timeouts (`json-rpc-stdio.tla.ts`), byte-chunk UTF-8 decoder state
 * splitting across multi-byte sequences, promise timing/async resolution.
 *
 * @covers packages/adapter-pi/src/rpc.ts
 */
type Scenario =
  | 'request_undefined_payload'
  | 'request_payload_merge'
  | 'request_overrides_id_type'
  | 'request_sequence_two'
  | 'request_returns_transport_value'
  | 'request_nullish_payload'
  | 'respond_ui_sends'
  | 'response_success_data'
  | 'response_success_missing'
  | 'response_success_string_false_resolves'
  | 'response_error_false_string_rejected'
  | 'response_error_false_missing_error_default'
  | 'response_error_false_empty_error_default'
  | 'response_error_false_nonstring_error_default'
  | 'response_missing_id_ignored'
  | 'response_empty_id_ignored'
  | 'response_nonstring_id_ignored'
  | 'response_ignored_invokes_no_handlers'
  | 'ui_request_routes_only_ui_handlers'
  | 'ui_request_no_ui_handlers_not_event'
  | 'event_routes_only_event_handlers'
  | 'unknown_type_routes_event'
  | 'missing_type_routes_event'
  | 'response_never_calls_handlers'
  | 'handlers_registered_in_order'
  | 'close_delegates'
  | 'is_open_delegates'
  | 'exited_delegates'
  | 'start_options_default'
  | 'start_options_cwd_env'
  | 'lines_empty_chunks'
  | 'lines_simple_chunks'
  | 'lines_no_newline_final'
  | 'lines_trailing_newline_no_extra'
  | 'lines_blank_line_preserved'
  | 'lines_crlf_strip_cr'
  | 'lines_only_one_cr_stripped'
  | 'lines_split_across_chunks'
  | 'lines_crlf_across_chunks'
  | 'lines_u2028_u2029_not_split'
  | 'lines_final_cr_stripped'
  | 'lines_leading_newline';

let scenario: Scenario = 'request_undefined_payload';

export const chooseRpcScenario = (next: Scenario) => {
  scenario = next;
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

interface MirrorTransport {
  open: boolean;
  closeCalls: number;
  closeResult: string;
  requestResult: unknown;
  exitedValue: number;
  sent: unknown[];
  requests: Array<{ key: string; label: string; payload: Record<string, unknown> }>;
  resolveCalls: Array<{ key: string; value: unknown }>;
  rejectCalls: Array<{ key: string; error: { code: string; message: string } }>;
}

interface RpcMirror {
  seq: number;
  eventHandlers: string[];
  uiHandlers: string[];
  eventDeliveries: string[];
  uiDeliveries: string[];
  lastRoute: string;
  transport: MirrorTransport;
}

const makeTransport = (): MirrorTransport => ({
  open: true,
  closeCalls: 0,
  closeResult: 'closed',
  requestResult: 'transport-result',
  exitedValue: 7,
  sent: [],
  requests: [],
  resolveCalls: [],
  rejectCalls: [],
});

const makeRpcMirror = (transport: MirrorTransport): RpcMirror => ({
  seq: 0,
  eventHandlers: [],
  uiHandlers: [],
  eventDeliveries: [],
  uiDeliveries: [],
  lastRoute: 'none',
  transport,
});

const registerEventMirror = (rpc: RpcMirror, id: string): void => {
  rpc.eventHandlers.push(id);
};

const registerUiMirror = (rpc: RpcMirror, id: string): void => {
  rpc.uiHandlers.push(id);
};

const dispatchMirror = (rpc: RpcMirror, record: Record<string, unknown>): void => {
  if (record['type'] === 'response') {
    const id = str(record['id']);
    if (!id) {
      rpc.lastRoute = 'ignored_no_id';
      return;
    }
    if (record['success'] === false) {
      const message = str(record['error']) ?? 'error';
      rpc.transport.rejectCalls.push({
        key: id,
        error: { code: 'INVALID_STATE', message },
      });
      rpc.lastRoute = 'reject';
    } else {
      rpc.transport.resolveCalls.push({ key: id, value: record['data'] });
      rpc.lastRoute = 'resolve';
    }
    return;
  }
  if (record['type'] === 'extension_ui_request') {
    for (const handler of rpc.uiHandlers) rpc.uiDeliveries.push(handler);
    rpc.lastRoute = 'ui';
    return;
  }
  for (const handler of rpc.eventHandlers) rpc.eventDeliveries.push(handler);
  rpc.lastRoute = 'event';
};

const requestMirror = (
  rpc: RpcMirror,
  type: string,
  payload: Record<string, unknown> | undefined,
): unknown => {
  rpc.seq += 1;
  const id = `pi-${rpc.seq}`;
  const merged: Record<string, unknown> = { ...(payload ?? {}), id, type };
  rpc.transport.requests.push({ key: id, label: type, payload: merged });
  return rpc.transport.requestResult;
};

const respondUiMirror = (rpc: RpcMirror, response: Record<string, unknown>): void => {
  rpc.transport.sent.push(response);
};

const isOpenMirror = (rpc: RpcMirror): boolean => rpc.transport.open;

const closeMirror = (rpc: RpcMirror): string => {
  rpc.transport.closeCalls += 1;
  rpc.transport.open = false;
  return rpc.transport.closeResult;
};

interface StartOptionsMirror {
  cwd?: string;
  env?: Record<string, string>;
}

const startConfigMirror = (argv: string[], opts: StartOptionsMirror): Record<string, unknown> => ({
  argv,
  ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
  ...(opts.env === undefined ? {} : { env: opts.env }),
  label: 'pi rpc',
  lineReader: 'readLfLines',
  onMessage: true,
  gracefulExitMs: 500,
});

const readLfLinesMirror = (chunks: string[]): string[] => {
  const lines: string[] = [];
  let buffer = '';
  for (const chunk of chunks) {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      let raw = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (raw.endsWith('\r')) raw = raw.slice(0, -1);
      lines.push(raw);
      nl = buffer.indexOf('\n');
    }
  }
  if (buffer.length > 0) {
    if (buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
    lines.push(buffer);
  }
  return lines;
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const rpcWrapperRulesHold = () => {
  if (scenario.startsWith('lines_')) return true;

  if (scenario === 'request_undefined_payload') {
    const rpc = makeRpcMirror(makeTransport());
    requestMirror(rpc, 'get_state', undefined);
    const req = rpc.transport.requests[0];
    return (
      rpc.seq === 1 &&
      req !== undefined &&
      req.key === 'pi-1' &&
      req.label === 'get_state' &&
      sameJson(req.payload, { id: 'pi-1', type: 'get_state' })
    );
  }
  if (scenario === 'request_payload_merge') {
    const rpc = makeRpcMirror(makeTransport());
    requestMirror(rpc, 'prompt', { foo: 1, nested: { a: true } });
    const req = rpc.transport.requests[0];
    return (
      req !== undefined &&
      sameJson(req.payload, {
        foo: 1,
        nested: { a: true },
        id: 'pi-1',
        type: 'prompt',
      })
    );
  }
  if (scenario === 'request_overrides_id_type') {
    const rpc = makeRpcMirror(makeTransport());
    requestMirror(rpc, 'prompt', { foo: 1, id: 'caller', type: 'evil' });
    const req = rpc.transport.requests[0];
    return (
      req !== undefined &&
      req.payload['id'] === 'pi-1' &&
      req.payload['type'] === 'prompt' &&
      req.payload['foo'] === 1 &&
      req.key === 'pi-1' &&
      req.label === 'prompt'
    );
  }
  if (scenario === 'request_sequence_two') {
    const rpc = makeRpcMirror(makeTransport());
    requestMirror(rpc, 'one', undefined);
    requestMirror(rpc, 'two', { x: 1 });
    return (
      rpc.seq === 2 &&
      rpc.transport.requests.length === 2 &&
      rpc.transport.requests[0]?.key === 'pi-1' &&
      rpc.transport.requests[0]?.label === 'one' &&
      rpc.transport.requests[1]?.key === 'pi-2' &&
      rpc.transport.requests[1]?.label === 'two' &&
      rpc.transport.requests[1]?.payload['x'] === 1 &&
      rpc.transport.requests[1]?.payload['id'] === 'pi-2'
    );
  }
  if (scenario === 'request_returns_transport_value') {
    const transport = makeTransport();
    transport.requestResult = { ok: 'yes' };
    const rpc = makeRpcMirror(transport);
    return sameJson(requestMirror(rpc, 'x', undefined), { ok: 'yes' });
  }
  if (scenario === 'request_nullish_payload') {
    const rpc = makeRpcMirror(makeTransport());
    requestMirror(rpc, 'x', null as unknown as Record<string, unknown> | undefined);
    return rpc.transport.requests.length === 1 && rpc.transport.requests[0]?.key === 'pi-1';
  }
  if (scenario === 'respond_ui_sends') {
    const rpc = makeRpcMirror(makeTransport());
    const response = { type: 'extension_ui_response', id: 'ui-1', confirmed: true };
    respondUiMirror(rpc, response);
    respondUiMirror(rpc, { id: 'ui-2' });
    return (
      rpc.transport.sent.length === 2 &&
      sameJson(rpc.transport.sent[0], response) &&
      sameJson(rpc.transport.sent[1], { id: 'ui-2' })
    );
  }
  if (scenario === 'response_success_data') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: true, data: { v: 1 } });
    return (
      rpc.lastRoute === 'resolve' &&
      rpc.transport.resolveCalls.length === 1 &&
      rpc.transport.resolveCalls[0]?.key === 'pi-1' &&
      sameJson(rpc.transport.resolveCalls[0]?.value, { v: 1 }) &&
      rpc.transport.rejectCalls.length === 0
    );
  }
  if (scenario === 'response_success_missing') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-2' });
    return (
      rpc.lastRoute === 'resolve' &&
      rpc.transport.resolveCalls.length === 1 &&
      rpc.transport.resolveCalls[0]?.key === 'pi-2' &&
      rpc.transport.resolveCalls[0]?.value === undefined
    );
  }
  if (scenario === 'response_success_string_false_resolves') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: 'false', data: 'd' });
    return rpc.lastRoute === 'resolve' && rpc.transport.rejectCalls.length === 0;
  }
  if (scenario === 'response_error_false_string_rejected') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: false, error: 'boom' });
    return (
      rpc.lastRoute === 'reject' &&
      rpc.transport.rejectCalls.length === 1 &&
      rpc.transport.rejectCalls[0]?.key === 'pi-1' &&
      rpc.transport.rejectCalls[0]?.error.code === 'INVALID_STATE' &&
      rpc.transport.rejectCalls[0]?.error.message === 'boom' &&
      rpc.transport.resolveCalls.length === 0
    );
  }
  if (scenario === 'response_error_false_missing_error_default') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: false });
    return rpc.transport.rejectCalls[0]?.error.message === 'error';
  }
  if (scenario === 'response_error_false_empty_error_default') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: false, error: '' });
    return rpc.transport.rejectCalls[0]?.error.message === 'error';
  }
  if (scenario === 'response_error_false_nonstring_error_default') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 'pi-1', success: false, error: 42 });
    return rpc.transport.rejectCalls[0]?.error.message === 'error';
  }
  if (scenario === 'response_missing_id_ignored') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u1');
    dispatchMirror(rpc, { type: 'response', success: false });
    return (
      rpc.lastRoute === 'ignored_no_id' &&
      rpc.transport.resolveCalls.length === 0 &&
      rpc.transport.rejectCalls.length === 0 &&
      rpc.eventDeliveries.length === 0 &&
      rpc.uiDeliveries.length === 0
    );
  }
  if (scenario === 'response_empty_id_ignored') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: '', success: true });
    return rpc.lastRoute === 'ignored_no_id' && rpc.transport.resolveCalls.length === 0;
  }
  if (scenario === 'response_nonstring_id_ignored') {
    const rpc = makeRpcMirror(makeTransport());
    dispatchMirror(rpc, { type: 'response', id: 1, success: true });
    return rpc.lastRoute === 'ignored_no_id' && rpc.transport.resolveCalls.length === 0;
  }
  if (scenario === 'response_ignored_invokes_no_handlers') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u1');
    dispatchMirror(rpc, { type: 'response', id: null, success: true, data: 1 });
    return rpc.eventDeliveries.length === 0 && rpc.uiDeliveries.length === 0;
  }
  if (scenario === 'ui_request_routes_only_ui_handlers') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u1');
    registerUiMirror(rpc, 'u2');
    dispatchMirror(rpc, { type: 'extension_ui_request', id: 'ui-1' });
    return (
      rpc.lastRoute === 'ui' &&
      sameJson(rpc.uiDeliveries, ['u1', 'u2']) &&
      rpc.eventDeliveries.length === 0 &&
      rpc.transport.resolveCalls.length === 0 &&
      rpc.transport.rejectCalls.length === 0
    );
  }
  if (scenario === 'ui_request_no_ui_handlers_not_event') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    dispatchMirror(rpc, { type: 'extension_ui_request' });
    return rpc.lastRoute === 'ui' && rpc.eventDeliveries.length === 0 && rpc.uiDeliveries.length === 0;
  }
  if (scenario === 'event_routes_only_event_handlers') {
    const rpc = makeRpcMirror(makeTransport());
    registerUiMirror(rpc, 'u1');
    registerEventMirror(rpc, 'e1');
    registerEventMirror(rpc, 'e2');
    dispatchMirror(rpc, { type: 'agent_start' });
    return (
      rpc.lastRoute === 'event' &&
      sameJson(rpc.eventDeliveries, ['e1', 'e2']) &&
      rpc.uiDeliveries.length === 0
    );
  }
  if (scenario === 'unknown_type_routes_event') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    dispatchMirror(rpc, { type: 'future_event', x: 1 });
    return rpc.lastRoute === 'event' && rpc.eventDeliveries.length === 1;
  }
  if (scenario === 'missing_type_routes_event') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u1');
    dispatchMirror(rpc, { x: 1 });
    return rpc.lastRoute === 'event' && rpc.eventDeliveries.length === 1 && rpc.uiDeliveries.length === 0;
  }
  if (scenario === 'response_never_calls_handlers') {
    const rpc = makeRpcMirror(makeTransport());
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u1');
    dispatchMirror(rpc, { type: 'response', id: 'pi-9', success: true, data: 1 });
    return rpc.lastRoute === 'resolve' && rpc.eventDeliveries.length === 0 && rpc.uiDeliveries.length === 0;
  }
  if (scenario === 'handlers_registered_in_order') {
    const rpc = makeRpcMirror(makeTransport());
    registerUiMirror(rpc, 'u1');
    registerEventMirror(rpc, 'e1');
    registerUiMirror(rpc, 'u2');
    registerEventMirror(rpc, 'e2');
    dispatchMirror(rpc, { type: 'extension_ui_request' });
    dispatchMirror(rpc, { type: 'agent_start' });
    return sameJson(rpc.uiDeliveries, ['u1', 'u2']) && sameJson(rpc.eventDeliveries, ['e1', 'e2']);
  }
  if (scenario === 'close_delegates') {
    const transport = makeTransport();
    const rpc = makeRpcMirror(transport);
    const first = closeMirror(rpc);
    const second = closeMirror(rpc);
    return first === 'closed' && second === 'closed' && transport.closeCalls === 2 && !isOpenMirror(rpc);
  }
  if (scenario === 'is_open_delegates') {
    const transport = makeTransport();
    const rpc = makeRpcMirror(transport);
    const before = isOpenMirror(rpc);
    transport.open = false;
    const after = isOpenMirror(rpc);
    return before === true && after === false;
  }
  if (scenario === 'exited_delegates') {
    const transport = makeTransport();
    transport.exitedValue = 42;
    const rpc = makeRpcMirror(transport);
    return rpc.transport.exitedValue === 42;
  }
  if (scenario === 'start_options_default') {
    return sameJson(startConfigMirror(['pi', '--mode', 'rpc'], {}), {
      argv: ['pi', '--mode', 'rpc'],
      label: 'pi rpc',
      lineReader: 'readLfLines',
      onMessage: true,
      gracefulExitMs: 500,
    });
  }
  if (scenario === 'start_options_cwd_env') {
    const config = startConfigMirror(['pi'], { cwd: '/work', env: { A: '1' } });
    return (
      config['cwd'] === '/work' &&
      sameJson(config['env'], { A: '1' }) &&
      config['label'] === 'pi rpc' &&
      config['gracefulExitMs'] === 500
    );
  }
  return false;
};

export const lfLineRulesHold = () => {
  if (!scenario.startsWith('lines_')) return true;
  if (scenario === 'lines_empty_chunks') return readLfLinesMirror([]).length === 0;
  if (scenario === 'lines_simple_chunks') {
    return sameJson(readLfLinesMirror(['a\n', 'b\n']), ['a', 'b']);
  }
  if (scenario === 'lines_no_newline_final') {
    return sameJson(readLfLinesMirror(['hello']), ['hello']);
  }
  if (scenario === 'lines_trailing_newline_no_extra') {
    return sameJson(readLfLinesMirror(['a\n']), ['a']);
  }
  if (scenario === 'lines_blank_line_preserved') {
    return sameJson(readLfLinesMirror(['a\n\nb']), ['a', '', 'b']);
  }
  if (scenario === 'lines_crlf_strip_cr') {
    return sameJson(readLfLinesMirror(['a\r\nb\r\n']), ['a', 'b']);
  }
  if (scenario === 'lines_only_one_cr_stripped') {
    return sameJson(readLfLinesMirror(['a\r\r\n']), ['a\r']);
  }
  if (scenario === 'lines_split_across_chunks') {
    return sameJson(readLfLinesMirror(['he', 'llo\nwo', 'rld']), ['hello', 'world']);
  }
  if (scenario === 'lines_crlf_across_chunks') {
    return sameJson(readLfLinesMirror(['a\r', '\nb']), ['a', 'b']);
  }
  if (scenario === 'lines_u2028_u2029_not_split') {
    const line = '{"text":"a\u2028b\u2029c"}';
    return sameJson(readLfLinesMirror([`${line}\n`, 'next']), [line, 'next']);
  }
  if (scenario === 'lines_final_cr_stripped') {
    return sameJson(readLfLinesMirror(['tail\r']), ['tail']);
  }
  if (scenario === 'lines_leading_newline') {
    return sameJson(readLfLinesMirror(['\na']), ['', 'a']);
  }
  return false;
};
