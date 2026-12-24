/**
 * DIRECT + MODELED seam — exercises the pure response framing seam extracted
 * from `packages/coordination/src/broker/client.ts`
 * (`src/broker/client-framing.ts`: `parseResponseLine`) and the pure endpoint
 * parser in `packages/coordination/src/broker/types.ts`
 * (`parseTcpEndpoint`, `MAX_FRAME_BYTES`). `client.ts` itself loads `node:net`
 * and Effect sockets, so its socket/connect/timeout/acquire-release plumbing
 * is excluded; the response-line classification that drives its callbacks is
 * verified directly through the extracted seam. `src/broker.ts` is a pure
 * re-export facade over client/dispatch/server/types with no independent
 * runtime behavior; its client/types surface is verified here and its dispatch
 * and server surfaces by `broker.tla.ts` and `dispatch-participant.tla.ts`.
 *
 * State: `endpointProbe` selects one of 10 TCP/unix endpoint strings;
 * `lineProbe` selects one of 12 NDJSON response line shapes.
 * Actions: `chooseEndpoint`, `chooseLine`.
 * Bounds: fixed literal probes; no generated combinations beyond the 10 x 12
 * probe product.
 * Properties: endpoint parsing splits on the final colon after optional
 * `tcp://`, rejects missing host/non-positive/non-finite ports with
 * `INVALID_STATE`, and agrees with an independent parser oracle; response
 * lines map to skip/done/invalid exactly as an independent oracle expects
 * (empty-id error frames accepted for the active request id, mismatched ids
 * skipped, ok/err/event frames carried with id, missing err code/message
 * defaulted, unknown kinds and malformed JSON classified invalid).
 * Exclusions: socket connect/close/data event wiring, request counter/id
 * generation, Effect timeout mapping (`BrokerTimeoutError`),
 * `createCoordClient` result/error throw translation, `broker.ts` module
 * loading (`node:net` transitive), `server.ts` framing (covered by
 * `broker.tla.ts`).
 * @covers packages/coordination/src/broker/types.ts packages/coordination/src/broker/client.ts packages/coordination/src/broker/client-framing.ts packages/coordination/src/broker.ts
 */
import { parseResponseLine } from '../src/broker/client-framing.ts';
import { MAX_FRAME_BYTES, parseTcpEndpoint } from '../src/broker/types.ts';
import { CoordError } from '../src/types.ts';

type EndpointProbe =
  | 'tcp://127.0.0.1:7777'
  | '127.0.0.1:7777'
  | 'tcp://[::1]:9000'
  | 'tcp://host:abc'
  | 'tcp://host:0'
  | 'tcp://host:-1'
  | ':7777'
  | 'tcp://host'
  | 'tcp://:7777'
  | 'tcp://host:12:34';

type LineProbe =
  | 'invalid_json'
  | 'array_line'
  | 'empty_id_err'
  | 'empty_id_err_defaults'
  | 'mismatch_id'
  | 'missing_id'
  | 'ok_frame'
  | 'err_frame'
  | 'err_frame_defaults'
  | 'event_frame'
  | 'unknown_kind'
  | 'id_only';

const REQUEST_ID = 'req_1';

let endpointProbe: EndpointProbe = 'tcp://127.0.0.1:7777';
let lineProbe: LineProbe = 'ok_frame';

export const chooseEndpoint = (next: EndpointProbe) => {
  endpointProbe = next;
};

export const chooseLine = (next: LineProbe) => {
  lineProbe = next;
};

const lineOf = (probe: LineProbe): string => {
  if (probe === 'invalid_json') return '{not json';
  if (probe === 'array_line') return '[]';
  if (probe === 'empty_id_err') return '{"id":"","kind":"err","code":"UNAUTHORISED","message":"bad token"}';
  if (probe === 'empty_id_err_defaults') return '{"id":"","kind":"err"}';
  if (probe === 'mismatch_id') return '{"id":"req_2","kind":"ok","result":1}';
  if (probe === 'missing_id') return '{"kind":"ok","result":1}';
  if (probe === 'ok_frame') return '{"id":"req_1","kind":"ok","result":{"pong":true}}';
  if (probe === 'err_frame') return '{"id":"req_1","kind":"err","code":"INVALID_STATE","message":"nope"}';
  if (probe === 'err_frame_defaults') return '{"id":"req_1","kind":"err"}';
  if (probe === 'event_frame') return '{"id":"req_1","kind":"event","data":{"type":"x"}}';
  if (probe === 'unknown_kind') return '{"id":"req_1","kind":"weird"}';
  return '{"id":"req_1"}';
};

const oracleEndpoint = (
  endpoint: EndpointProbe,
): { readonly ok: true; readonly host: string; readonly port: number } | { readonly ok: false } => {
  if (endpoint === 'tcp://127.0.0.1:7777' || endpoint === '127.0.0.1:7777') {
    return { ok: true, host: '127.0.0.1', port: 7777 };
  }
  if (endpoint === 'tcp://[::1]:9000') return { ok: true, host: '[::1]', port: 9000 };
  if (endpoint === 'tcp://host:12:34') return { ok: true, host: 'host:12', port: 34 };
  return { ok: false };
};

const endpointOutcome = (): { readonly ok: boolean; readonly right: boolean } => {
  try {
    const parsed = parseTcpEndpoint(endpointProbe);
    const expected = oracleEndpoint(endpointProbe);
    if (!expected.ok) return { ok: true, right: false };
    return {
      ok: true,
      right: parsed.host === expected.host && parsed.port === expected.port,
    };
  } catch (error) {
    const expected = oracleEndpoint(endpointProbe);
    return {
      ok: error instanceof CoordError && error.code === 'INVALID_STATE',
      right: !expected.ok,
    };
  }
};

type ExpectedResponse = 'skip' | 'invalid' | 'err_frame' | 'err_defaults' | 'ok_frame' | 'event_frame';

const expectedResponse = (probe: LineProbe): ExpectedResponse => {
  if (probe === 'invalid_json' || probe === 'unknown_kind' || probe === 'id_only') return 'invalid';
  if (probe === 'array_line' || probe === 'mismatch_id' || probe === 'missing_id') {
    return 'skip';
  }
  if (probe === 'empty_id_err' || probe === 'err_frame') return 'err_frame';
  if (probe === 'empty_id_err_defaults' || probe === 'err_frame_defaults') return 'err_defaults';
  if (probe === 'ok_frame') return 'ok_frame';
  return 'event_frame';
};

const responseOutcomeMatches = (): boolean => {
  const parsed = parseResponseLine(lineOf(lineProbe), REQUEST_ID);
  const expected = expectedResponse(lineProbe);
  if (expected === 'skip') return parsed.kind === 'skip';
  if (expected === 'invalid') return parsed.kind === 'invalid';
  if (parsed.kind !== 'done') return false;
  const frame = parsed.frame;
  if (frame.id !== REQUEST_ID) return false;
  if (expected === 'ok_frame') return frame.kind === 'ok' && frame.id === REQUEST_ID;
  if (expected === 'event_frame') return frame.kind === 'event' && frame.id === REQUEST_ID;
  if (frame.kind !== 'err') return false;
  if (expected === 'err_defaults') return frame.code === 'INVALID_STATE' && frame.message === '';
  if (lineProbe === 'empty_id_err') {
    return frame.code === 'UNAUTHORISED' && frame.message === 'bad token';
  }
  return frame.code === 'INVALID_STATE' && frame.message === 'nope';
};

export const endpointParsingMatchesOracle = () => {
  const outcome = endpointOutcome();
  return outcome.ok && outcome.right;
};

export const responseFramingMatchesOracle = () => responseOutcomeMatches();

export const frameSizeContractIsPositive = () =>
  Number.isInteger(MAX_FRAME_BYTES) && MAX_FRAME_BYTES === 1024 * 1024 && MAX_FRAME_BYTES > 0;

export const invalidJsonAndUnknownKindsAreDistinctReasons = () => {
  const badJson = parseResponseLine('{not json', REQUEST_ID);
  const badKind = parseResponseLine('{"id":"req_1","kind":"weird"}', REQUEST_ID);
  return (
    badJson.kind === 'invalid' &&
    badKind.kind === 'invalid' &&
    badJson.reason === 'broker returned invalid JSON response' &&
    badKind.reason === 'broker returned an unknown response frame'
  );
};
