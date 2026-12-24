/**
 * DIRECT — exercises the browser HTTP transport layer:
 * `packages/web-sdk/src/client/runtime/http-transport.ts` (`createHttpTransport`,
 * `query`, `enc`, token/authorization injection, bounded fetch/response wire
 * decoding, JSON body/upload construction, error normalization, 401 refresh
 * retry, binary stream, JWT `sessionId` parsing), `src/client/runtime/http-deadline.ts`
 * (`withDeadline`, `timeoutError`, `readBoundedBody`), `src/client/runtime/wire-url.ts`
 * (`encodeQueryComponent`, `buildQueryString`), and `src/client/runtime/sse-parse.ts`
 * (`splitSseFrames`, `parseSseFrameData`, `nextSseCursor`).
 *
 * State: `lastCase` selects one of 12 transport scenarios; `caseHolds` records
 * the asynchronously evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed fake fetch sequences, response fixtures, headers, and tokens;
 * each scenario builds a fresh transport.
 * Properties: query encoding/omission/repetition; SSE framing/remainder, data
 * extraction and cursor validation; timeout error shape and parent-signal
 * deadline passthrough/body rejection propagation; URL normalization and bearer
 * header injection; JSON body/content-type; 204/text/empty response decoding;
 * error envelope -> `WireError` normalization (status/code/message/hint),
 * non-JSON success rejection, schema mismatch `INVALID_RESPONSE`; JWT `sid`
 * extraction/invalid token handling and logout reset; 401 single refresh retry
 * success/failure + `onUnauthenticated`; upload `POST`/media-type/body; binary
 * stream accept header and error decoding.
 * Exclusions: real timers/`AbortSignal.timeout` expiry and backoff sleeps
 * (TLA-ts cannot keep pending timers in model state), `openSseStream` live
 * reader/reconnect loop (requires `TextDecoder`/`ReadableStream`, unavailable in
 * the TLA-ts realm; framing/cursor helpers are modeled directly), BroadcastChannel
 * multi-tab messaging (`window` absent), navigator.locks refresh serialization,
 * React consumers.
 */

import * as v from 'valibot';
import {
  type DeadlineHandle,
  readBoundedBody,
  timeoutError,
  withDeadline,
} from '../src/client/runtime/http-deadline.ts';
import {
  createHttpTransport,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  enc,
  query,
  WireError,
} from '../src/client/runtime/http-transport.ts';
import { nextSseCursor, parseSseFrameData, splitSseFrames } from '../src/client/runtime/sse-parse.ts';
import { authRefreshDecoder, loginResultDecoder } from '../src/client/runtime/wire-core-schemas.ts';
import { decodeText, decodeVoid, schemaDecoder, WireDecodeError } from '../src/client/runtime/wire-decode.ts';

type CaseId =
  | 'query_helpers'
  | 'sse_frames'
  | 'deadline_handles'
  | 'call_basic'
  | 'call_body_forms'
  | 'call_errors'
  | 'session_id'
  | 'refresh_retry'
  | 'refresh_failure'
  | 'upload'
  | 'binary_stream'
  | 'decode_contracts';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

interface FakeResponse extends Response {
  readonly _bodyText: string;
  readonly _status: number;
}

const headersToRecord = (headers: HeadersInit | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      out[pair[0]] = pair[1];
    }
  } else if (typeof headers === 'object' && headers !== null) {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
};

const fakeResponse = (
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): FakeResponse => {
  const hasBody = status !== 204 && status !== 205;
  const text = !hasBody ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const lowerHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(extraHeaders)) lowerHeaders[key.toLowerCase()] = value;
  const headers = {
    get: (name: string): string | null => lowerHeaders[name.toLowerCase()] ?? null,
    has: (name: string): boolean => name.toLowerCase() in lowerHeaders,
  };
  const response = {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 500 ? 'Internal Server Error' : '',
    headers,
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
    _bodyText: text,
    _status: status,
  };
  return response as unknown as FakeResponse;
};

interface RecordedRequest {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly credentials: string | undefined;
  readonly signalAborted: boolean;
}

const makeFetch = (
  handler: (record: { url: string; init: RequestInit | undefined; callIndex: number }) => FakeResponse,
  requests: RecordedRequest[],
): typeof fetch => {
  let callIndex = 0;
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    callIndex += 1;
    const response = handler({ url, init, callIndex });
    requests.push({
      url,
      method: init?.method,
      headers: headersToRecord(init?.headers),
      body: init?.body,
      credentials: typeof init?.credentials === 'string' ? init.credentials : undefined,
      signalAborted: init?.signal?.aborted === true,
    });
    return response;
  };
  return fn as unknown as typeof fetch;
};

const rejectsWire = async (
  run: () => Promise<unknown>,
  expected: { status: number; code: string; message?: string; hint?: string; includes?: string },
): Promise<boolean> => {
  try {
    await run();
    return false;
  } catch (error) {
    if (!(error instanceof WireError)) return false;
    return (
      error.status === expected.status &&
      error.code === expected.code &&
      (expected.message === undefined || error.message === expected.message) &&
      (expected.hint === undefined || error.hint === expected.hint) &&
      (expected.includes === undefined || error.message.includes(expected.includes))
    );
  }
};

const b64urlPayload = (encoded: string): string => `e30.${encoded}.sig`;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'query_helpers') {
    return (
      query({ a: undefined, b: 1 }) === '?b=1' &&
      query({}) === '' &&
      query({ a: 'x y', b: true, c: 0 }) === '?a=x+y&b=true&c=0' &&
      query({ path: ['a', 'b'] }) === '?path=a&path=b' &&
      query({ 'k!': "!'()~" }) === '?k%21=%21%27%28%29%7E' &&
      enc('a/b c') === 'a%2Fb%20c' &&
      query({ a: '' }) === '?a='
    );
  }
  if (id === 'sse_frames') {
    const split = splitSseFrames('data: 1\n\ndata: 2\n\nrest');
    const none = splitSseFrames('no frame yet');
    let invalidThrew = false;
    try {
      nextSseCursor(0, -1);
    } catch (error) {
      invalidThrew = error instanceof WireDecodeError;
    }
    let nanThrew = false;
    try {
      nextSseCursor(0, Number.NaN);
    } catch (error) {
      nanThrew = error instanceof WireDecodeError;
    }
    return (
      split.frames.length === 2 &&
      split.frames[0] === 'data: 1' &&
      split.frames[1] === 'data: 2' &&
      split.remainder === 'rest' &&
      none.frames.length === 0 &&
      none.remainder === 'no frame yet' &&
      parseSseFrameData('event: x\nid: 7\ndata: {"a":1}\ndata: [2]') === '{"a":1}\n[2]' &&
      parseSseFrameData('event: only') === '' &&
      nextSseCursor(5, 4) === 5 &&
      nextSseCursor(5, 7) === 7 &&
      nextSseCursor(0, 0) === 0 &&
      invalidThrew &&
      nanThrew
    );
  }
  if (id === 'deadline_handles') {
    const timedOut = timeoutError(1500);
    const ac = new AbortController();
    ac.abort('parent-stop');
    const handle: DeadlineHandle = withDeadline(0, ac.signal);
    const ac2 = new AbortController();
    const live: DeadlineHandle = withDeadline(0, ac2.signal);
    const noParent = withDeadline(0);
    const success = await readBoundedBody(
      { response: fakeResponse({}), deadline: live, timeoutMs: 0, done: () => {} },
      async () => 'value',
    );
    let propagated = false;
    try {
      await readBoundedBody(
        { response: fakeResponse({}), deadline: live, timeoutMs: 0, done: () => {} },
        async () => {
          throw new Error('read boom');
        },
      );
    } catch (error) {
      propagated = error instanceof Error && error.message === 'read boom';
    }
    return (
      timedOut instanceof WireError &&
      timedOut.status === 0 &&
      timedOut.code === 'TIMEOUT' &&
      timedOut.message === 'request timed out after 1500 ms' &&
      handle.signal === ac.signal &&
      handle.timedOut() === false &&
      live.signal === ac2.signal &&
      live.timedOut() === false &&
      live.signal.aborted === false &&
      noParent.signal.aborted === false &&
      typeof noParent.cleanup === 'function' &&
      success === 'value' &&
      propagated
    );
  }
  if (id === 'call_basic') {
    const requests: RecordedRequest[] = [];
    const fetchImpl = makeFetch(() => fakeResponse({ id: 'x' }), requests);
    const transport = createHttpTransport({
      baseUrl: 'http://api.example/',
      token: 'tok',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
    });
    const decoder = schemaDecoder(v.object({ id: v.string() }));
    const result = await transport.call('GET', '/api/x', undefined, undefined, { decode: decoder });
    const request = requests[0];
    return (
      DEFAULT_REQUEST_TIMEOUT_MS === 30_000 &&
      DEFAULT_UPLOAD_TIMEOUT_MS === 120_000 &&
      transport.baseUrl === 'http://api.example' &&
      result.id === 'x' &&
      request !== undefined &&
      request.url === 'http://api.example/api/x' &&
      request.method === 'GET' &&
      request.headers['authorization'] === 'Bearer tok' &&
      request.credentials === 'same-origin' &&
      request.body === undefined &&
      transport.tokenizedUrl('/api/x') === 'http://api.example/api/x' &&
      transport.tokenizedUrl('https://other.example/y') === 'https://other.example/y' &&
      transport.sessionId() === null
    );
  }
  if (id === 'call_body_forms') {
    const requests: RecordedRequest[] = [];
    let mode = 'json';
    const fetchImpl = makeFetch(() => {
      if (mode === 'text') return fakeResponse('hello', 200);
      if (mode === 'empty') return fakeResponse(undefined, 204);
      if (mode === 'headers') return fakeResponse({ id: 'h1' }, 200, { 'x-dirijen-seq': '9' });
      return fakeResponse({ id: 'b1' });
    }, requests);
    const transport = createHttpTransport({
      token: 'tok',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
    });
    const decoder = schemaDecoder(v.object({ id: v.string() }));
    const bodyResult = await transport.call('POST', '/api/y', { a: 1 }, undefined, { decode: decoder });
    mode = 'text';
    const textResult = await transport.call('GET', '/api/text', undefined, true, {
      decode: decodeText,
    });
    mode = 'empty';
    const voidResult = await transport.call('DELETE', '/api/z', undefined, undefined, {
      decode: decodeVoid,
    });
    mode = 'headers';
    const withHeaders = await transport.callWithHeaders('GET', '/api/h', undefined, undefined, {
      decode: decoder,
    });
    const bodyRequest = requests[0];
    return (
      bodyResult.id === 'b1' &&
      bodyRequest?.method === 'POST' &&
      bodyRequest.headers['content-type'] === 'application/json' &&
      bodyRequest.body === JSON.stringify({ a: 1 }) &&
      textResult === 'hello' &&
      voidResult === undefined &&
      requests[2]?.method === 'DELETE' &&
      withHeaders.data.id === 'h1' &&
      withHeaders.headers.get('x-dirijen-seq') === '9'
    );
  }
  if (id === 'call_errors') {
    const requests: RecordedRequest[] = [];
    let mode = 'error_envelope';
    const fetchImpl = makeFetch(() => {
      if (mode === 'error_envelope') {
        return fakeResponse({ error: { code: 'BAD', message: 'bad request', hint: 'fix it' } }, 400);
      }
      if (mode === 'plain_error') return fakeResponse('boom', 500);
      if (mode === 'empty_error') return fakeResponse('', 500);
      if (mode === 'bad_json') return fakeResponse('<html>proxy</html>', 200);
      if (mode === 'bad_shape') return fakeResponse({ nope: true }, 200);
      return fakeResponse(undefined, 200);
    }, requests);
    const transport = createHttpTransport({ fetchImpl, requestTimeoutMs: 0, uploadTimeoutMs: 0 });
    const decoder = schemaDecoder(v.object({ id: v.string() }));
    const envelope = await rejectsWire(
      () => transport.call('GET', '/api/e1', undefined, undefined, { decode: decoder }),
      { status: 400, code: 'BAD', message: 'bad request', hint: 'fix it' },
    );
    mode = 'plain_error';
    const plain = await rejectsWire(
      () => transport.call('GET', '/api/e2', undefined, undefined, { decode: decoder }),
      { status: 500, code: 'INTERNAL', message: 'boom' },
    );
    mode = 'empty_error';
    const empty = await rejectsWire(
      () => transport.call('GET', '/api/e3', undefined, undefined, { decode: decoder }),
      { status: 500, code: 'INTERNAL', message: 'Internal Server Error' },
    );
    mode = 'bad_json';
    const badJson = await rejectsWire(
      () => transport.call('GET', '/api/e4', undefined, undefined, { decode: decoder }),
      { status: 200, code: 'INVALID_RESPONSE', message: 'successful response was not valid JSON' },
    );
    mode = 'bad_shape';
    const badShape = await rejectsWire(
      () => transport.call('GET', '/api/e5', undefined, undefined, { decode: decoder }),
      { status: 200, code: 'INVALID_RESPONSE', includes: 'id' },
    );
    const untyped = await transport.call('GET', '/api/e5');
    void untyped;
    return envelope && plain && empty && badJson && badShape;
  }
  if (id === 'session_id') {
    const fetchImpl = makeFetch(() => fakeResponse({}), []);
    const transport = createHttpTransport({ fetchImpl, requestTimeoutMs: 0, uploadTimeoutMs: 0 });
    const initial = transport.sessionId();
    transport.setAccessToken(b64urlPayload('eyJzaWQiOiJzZXNzLTEifQ'));
    const parsed = transport.sessionId();
    transport.setAccessToken(b64urlPayload('eyJzaWQiOiIgICJ9'));
    const emptySid = transport.sessionId();
    transport.setAccessToken(b64urlPayload('bm90anNvbg'));
    const notJson = transport.sessionId();
    transport.setAccessToken(b64urlPayload('eyJzaWQiOjEyM30'));
    const nonStringSid = transport.sessionId();
    transport.setAccessToken('a.b');
    const twoParts = transport.sessionId();
    transport.setAccessToken(null);
    const afterNull = transport.sessionId();
    transport.notifyLoggedOut();
    return (
      initial === null &&
      parsed === 'sess-1' &&
      emptySid === null &&
      notJson === null &&
      nonStringSid === null &&
      twoParts === null &&
      afterNull === null &&
      transport.sessionId() === null
    );
  }
  if (id === 'refresh_retry') {
    const requests: RecordedRequest[] = [];
    const fetchImpl = makeFetch(({ url, callIndex }) => {
      if (url.endsWith('/api/auth/refresh')) {
        return fakeResponse({ accessToken: 'new', expiresAt: 1_700_000_000_000 }, 200);
      }
      if (url.endsWith('/api/data') && callIndex === 1) {
        return fakeResponse({ error: { code: 'UNAUTHORIZED', message: 'expired' } }, 401);
      }
      return fakeResponse({ value: 1 }, 200);
    }, requests);
    const transport = createHttpTransport({
      baseUrl: 'http://api.example',
      token: 'old',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
    });
    const decoder = schemaDecoder(v.object({ value: v.number() }));
    const result = await transport.call('GET', '/api/data', undefined, undefined, { decode: decoder });
    const sequence = requests.map((request) => `${request.method ?? ''}:${request.url}`).join('|');
    return (
      result.value === 1 &&
      sequence ===
        'GET:http://api.example/api/data|POST:http://api.example/api/auth/refresh|GET:http://api.example/api/data' &&
      requests[0]?.headers['authorization'] === 'Bearer old' &&
      requests[1]?.headers['content-type'] === 'application/json' &&
      requests[1]?.body === '{}' &&
      requests[2]?.headers['authorization'] === 'Bearer new' &&
      transport.sessionId() === null
    );
  }
  if (id === 'refresh_failure') {
    const requests: RecordedRequest[] = [];
    let unauth = 0;
    const fetchImpl = makeFetch(({ url }) => {
      if (url.endsWith('/api/auth/refresh')) return fakeResponse('', 401);
      return fakeResponse({ error: { code: 'UNAUTHORIZED', message: 'expired' } }, 401);
    }, requests);
    const transport = createHttpTransport({
      baseUrl: 'http://api.example',
      token: 'old',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
      onUnauthenticated: () => {
        unauth += 1;
      },
    });
    const decoder = schemaDecoder(v.object({ value: v.number() }));
    const failed = await rejectsWire(
      () => transport.call('GET', '/api/data', undefined, undefined, { decode: decoder }),
      { status: 401, code: 'UNAUTHORIZED', message: 'expired' },
    );
    const refreshOk = await transport.refreshSession({ silent: true });
    const count = requests.length;
    return failed && !refreshOk && unauth === 1 && count === 3 && transport.sessionId() === null;
  }
  if (id === 'upload') {
    const requests: RecordedRequest[] = [];
    const fetchImpl = makeFetch(() => fakeResponse({ id: 'a1' }, 200), requests);
    const transport = createHttpTransport({
      baseUrl: 'http://api.example',
      token: 'tok',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
    });
    const decoder = schemaDecoder(v.object({ id: v.string() }));
    const fakeFile = { size: 3, type: 'image/png' } as unknown as Blob;
    const result = await transport.upload('/api/attachments?name=a', fakeFile, 'image/png', {
      decode: decoder,
    });
    const request = requests[0];
    return (
      result.id === 'a1' &&
      request?.method === 'POST' &&
      request.url === 'http://api.example/api/attachments?name=a' &&
      request.headers['content-type'] === 'image/png' &&
      request.headers['authorization'] === 'Bearer tok' &&
      request.credentials === 'same-origin' &&
      request.body === fakeFile
    );
  }
  if (id === 'binary_stream') {
    const requests: RecordedRequest[] = [];
    let mode = 'ok';
    const fetchImpl = makeFetch(() => {
      if (mode === 'err') {
        return fakeResponse({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
      }
      return fakeResponse('binary', 200);
    }, requests);
    const transport = createHttpTransport({
      token: 'tok',
      fetchImpl,
      requestTimeoutMs: 0,
      uploadTimeoutMs: 0,
    });
    const ac = new AbortController();
    const okResponse = await transport.openBinaryStream('/api/blob', { signal: ac.signal });
    const okRequest = requests[0];
    mode = 'err';
    const denied = await rejectsWire(() => transport.openBinaryStream('/api/blob2'), {
      status: 404,
      code: 'NOT_FOUND',
      message: 'missing',
    });
    return (
      okResponse.status === 200 &&
      okRequest?.method === 'GET' &&
      okRequest.headers['accept'] === 'application/octet-stream' &&
      okRequest.headers['authorization'] === 'Bearer tok' &&
      okRequest.credentials === 'same-origin' &&
      denied
    );
  }
  const refreshed = authRefreshDecoder({ accessToken: 't', expiresAt: 1 });
  const login = loginResultDecoder({ ok: true, detail: 'detail' });
  const decoder = schemaDecoder(v.object({ id: v.string() }));
  const text = decodeText('value');
  const voidValue = decodeVoid(null);
  return (
    refreshed.accessToken === 't' &&
    login.ok &&
    decoder({ id: 'x' }).id === 'x' &&
    text === 'value' &&
    voidValue === undefined
  );
};

export const checkHttpCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const httpCasesHold = () => lastCase === 'none' || caseHolds;
