/**
 * HTTP transport ports (T04-13 / 10:WS-06): injectable auth flow, endpoints,
 * clock, cross-tab channel/locks realm ports, and SSE retry/backoff policy —
 * with no dependence on `window` or real timers.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type AuthBroadcastChannelPort,
  type AuthLockPort,
  createHttpTransport,
  resolveTransportUrl,
  sseReconnectDelayMs,
  WireError,
} from '../src/client/runtime/http-transport.ts';

interface Recorded {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

function headersRecord(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  if (init instanceof Headers) {
    init.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(init)) {
    for (const [key, value] of init) out[key.toLowerCase()] = value;
    return out;
  }
  for (const [key, value] of Object.entries(init)) out[key.toLowerCase()] = String(value);
  return out;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

test('transport resolves absolute, protocol-relative, blob/data, and relative URLs', () => {
  assert.equal(resolveTransportUrl('http://api.example', '/api/x'), 'http://api.example/api/x');
  assert.equal(
    resolveTransportUrl('http://api.example', 'https://other.example/x'),
    'https://other.example/x',
  );
  assert.equal(resolveTransportUrl('http://api.example', '//cdn.example/x'), '//cdn.example/x');
  assert.equal(resolveTransportUrl('http://api.example', 'blob:abc'), 'blob:abc');
  assert.equal(resolveTransportUrl('http://api.example', 'data:text/plain,hi'), 'data:text/plain,hi');
});

test('SSE reconnect delay respects injected retry policy bounds', () => {
  const policy = { baseDelayMs: 100, maxBackoffMs: 350, maxAttemptExponent: 2 };
  assert.equal(sseReconnectDelayMs(0, policy), 100);
  assert.equal(sseReconnectDelayMs(1, policy), 200);
  assert.equal(sseReconnectDelayMs(2, policy), 350);
  assert.equal(sseReconnectDelayMs(9, policy), 350);
  // Default policy preserves prior 250ms * 2^min(attempt, 6), capped at 10s.
  assert.equal(sseReconnectDelayMs(0), 250);
  assert.equal(sseReconnectDelayMs(2), 1_000);
  assert.equal(sseReconnectDelayMs(10), 10_000);
});

test('custom auth path/refresh path, custom refresh port, lock port and channel factory are injected', async () => {
  const requests: Recorded[] = [];
  const channelMessages: unknown[] = [];
  let channelName = '';
  let lockName = '';
  let lockCalls = 0;
  let refreshCalls = 0;
  let refreshContextUrl = '';
  let fetchCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    fetchCalls += 1;
    requests.push({
      url,
      method: init?.method,
      headers: headersRecord(init?.headers),
      body: init?.body,
    });
    if (url.endsWith('/custom/auth/status')) {
      return errorResponse(401, 'UNAUTHORIZED', 'auth endpoint');
    }
    if (url.endsWith('/api/data')) {
      const auth = headersRecord(init?.headers)['authorization'];
      if (auth === 'Bearer old') return errorResponse(401, 'UNAUTHORIZED', 'expired');
      return jsonResponse({ value: 7 });
    }
    return jsonResponse({});
  }) as typeof fetch;

  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    token: 'old',
    fetchImpl,
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    auth: {
      pathPrefix: '/custom/auth/',
      refreshPath: '/custom/auth/refresh',
      channelName: 'custom:auth',
      lockName: 'custom:refresh-lock',
      refresh: async (context) => {
        refreshCalls += 1;
        refreshContextUrl = context.url;
        return { accessToken: 'new', expiresAt: 5_000 };
      },
    },
    realm: {
      createBroadcastChannel: (name) => {
        channelName = name;
        return {
          addEventListener: () => {},
          postMessage: (message) => {
            channelMessages.push(message);
          },
        } satisfies AuthBroadcastChannelPort;
      },
      locks: {
        request: async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
          lockName = name;
          lockCalls += 1;
          return callback();
        },
      } satisfies AuthLockPort,
    },
  });

  await assert.rejects(
    transport.call('GET', '/custom/auth/status'),
    (error: unknown) =>
      error instanceof WireError && error.status === 401 && error.message === 'auth endpoint',
  );
  assert.equal(refreshCalls, 0, 'auth-endpoint 401 must not trigger refresh flow');
  assert.equal(requests.length, 1);

  const value = await transport.call<{ value: number }>('GET', '/api/data');
  assert.equal(value.value, 7);
  assert.equal(refreshCalls, 1);
  assert.equal(refreshContextUrl, 'http://api.example/custom/auth/refresh');
  assert.equal(channelName, 'custom:auth');
  assert.equal(lockName, 'custom:refresh-lock');
  assert.equal(lockCalls, 1);
  assert.equal(channelMessages.length, 1);
  assert.deepEqual(channelMessages[0], {
    type: 'refreshed',
    accessToken: 'new',
    expiresAt: 5_000,
  });
  assert.equal(requests.at(-1)?.headers['authorization'], 'Bearer new');
  assert.equal(fetchCalls, 3, 'auth 401, data 401, retried data only');
});

test('built-in refresh uses the configured refresh path', async () => {
  const requests: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requests.push({
      url,
      method: init?.method,
      headers: headersRecord(init?.headers),
      body: init?.body,
    });
    if (url === 'http://api.example/custom/refresh') {
      return jsonResponse({ accessToken: 'fresh', expiresAt: 9_000 });
    }
    if (url === 'http://api.example/api/data') {
      return headersRecord(init?.headers)['authorization'] === 'Bearer old'
        ? errorResponse(401, 'UNAUTHORIZED', 'expired')
        : jsonResponse({ ok: true });
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;
  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    token: 'old',
    fetchImpl,
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    auth: { pathPrefix: '/custom/auth/', refreshPath: '/custom/refresh', channelName: null },
  });
  assert.deepEqual(await transport.call('GET', '/api/data'), { ok: true });
  assert.equal(
    requests.map((entry) => `${entry.method ?? ''}:${entry.url}`).join('|'),
    'GET:http://api.example/api/data|POST:http://api.example/custom/refresh|GET:http://api.example/api/data',
  );
  assert.equal(requests[1]?.headers['content-type'], 'application/json');
  assert.equal(requests[1]?.body, '{}');
  assert.equal(requests[2]?.headers['authorization'], 'Bearer fresh');
});

test('injected clock drives proactive refresh and skips auth endpoints', async () => {
  let now = 1_000;
  let refreshCalls = 0;
  const requests: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requests.push({
      url,
      method: init?.method,
      headers: headersRecord(init?.headers),
      body: init?.body,
    });
    return jsonResponse({ ok: true });
  }) as typeof fetch;
  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    token: 'initial',
    fetchImpl,
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    clock: { now: () => now },
    auth: {
      channelName: null,
      proactiveRefreshSkewMs: 1_000,
      refresh: async () => {
        refreshCalls += 1;
        return { accessToken: `refreshed-${refreshCalls}`, expiresAt: refreshCalls === 1 ? 5_000 : 12_000 };
      },
    },
  });
  transport.setAccessToken('soon-expiring', 5_000);
  now = 4_500; // within 1000ms skew of expiry
  await transport.call('GET', '/api/data');
  assert.equal(refreshCalls, 1);
  assert.equal(requests[0]?.headers['authorization'], 'Bearer refreshed-1');

  now = 2_000; // outside skew of refreshed expiry 12000
  await transport.call('GET', '/api/data');
  assert.equal(refreshCalls, 1, 'clock before skew does not refresh');

  const before = requests.length;
  await transport.call('GET', '/api/auth/login', { user: 'x' });
  assert.equal(requests.length, before + 1);
  assert.equal(refreshCalls, 1, 'auth path requests bypass proactive refresh');
});

test('external token port and cross-tab channel messages update authorization and logout', async () => {
  let externalToken: string | null = 'ext-1';
  const tokenChanges: Array<[string | null, number | null]> = [];
  let listener: ((event: { data: unknown }) => void) | null = null;
  const posted: unknown[] = [];
  const channel: AuthBroadcastChannelPort = {
    addEventListener: (_type, handler) => {
      listener = handler;
    },
    postMessage: (message) => {
      posted.push(message);
    },
  };
  let unauth = 0;
  const headersSeen: Array<string | undefined> = [];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    headersSeen.push(headersRecord(init?.headers)['authorization']);
    return jsonResponse({ ok: true });
  }) as typeof fetch;
  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    fetchImpl,
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    onUnauthenticated: () => {
      unauth += 1;
    },
    auth: {
      getAccessToken: () => externalToken,
      onTokenChanged: (token, expiresAt) => {
        externalToken = token;
        tokenChanges.push([token, expiresAt]);
      },
    },
    realm: { broadcastChannel: channel, locks: null },
  });
  await transport.call('GET', '/api/data');
  assert.equal(headersSeen.at(-1), 'Bearer ext-1');

  listener?.({ data: { type: 'refreshed', accessToken: 'tab-token', expiresAt: 4_000_000_000_000 } });
  assert.equal(externalToken, 'tab-token');
  assert.deepEqual(tokenChanges.at(-1), ['tab-token', 4_000_000_000_000]);
  await transport.call('GET', '/api/data');
  assert.equal(headersSeen.at(-1), 'Bearer tab-token');

  listener?.({ data: { type: 'logged-out' } });
  assert.equal(externalToken, null);
  assert.equal(unauth, 1);
  transport.setAccessToken('manual', 99);
  assert.deepEqual(posted.at(-1), { type: 'refreshed', accessToken: 'manual', expiresAt: 99 });
});

test('SSE reconnect uses injected sleep/backoff policy and close stops the loop', async () => {
  const sleeps: number[] = [];
  const errors: Array<{ attempt: number; error: unknown }> = [];
  let stream: ReturnType<ReturnType<typeof createHttpTransport>['openSseStream']> | null = null;
  let calls = 0;
  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    token: 'tok',
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    auth: { channelName: null },
    retry: { baseDelayMs: 10, maxBackoffMs: 35, maxAttemptExponent: 2 },
    realm: {
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length >= 4) stream?.close();
      },
    },
    fetchImpl: (async () => {
      calls += 1;
      return errorResponse(503, 'UNAVAILABLE', 'busy');
    }) as typeof fetch,
  });
  stream = transport.openSseStream<{ seq: number }>({
    buildUrl: (cursor) => `/api/events?after=${cursor}`,
    cursorOf: (item) => item.seq,
    decode: (raw) => raw as { seq: number },
    onError: (error, attempt) => {
      errors.push({ attempt, error });
    },
  });
  const deadline = Date.now() + 2_000;
  while (!stream.closed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(stream.closed, true);
  assert.deepEqual(sleeps.slice(0, 4), [20, 35, 35, 35]);
  assert.ok(errors.length >= 4);
  assert.ok(calls >= 4);
  assert.equal(stream.lastSeq, 0);
});

test('openBinaryStream forwards extra headers through the authenticated transport', async () => {
  let seenHeaders: Record<string, string> = {};
  const transport = createHttpTransport({
    baseUrl: 'http://api.example',
    token: 'binary-token',
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
    auth: { channelName: null },
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      seenHeaders = headersRecord(init?.headers);
      return new Response(new Uint8Array([1, 2]), { status: 206 });
    }) as typeof fetch,
  });
  const response = await transport.openBinaryStream('/api/sessions/s1/files/download', {
    headers: { Range: 'bytes=0-1' },
  });
  assert.equal(response.status, 206);
  assert.equal(seenHeaders['range'], 'bytes=0-1');
  assert.equal(seenHeaders['accept'], 'application/octet-stream');
  assert.equal(seenHeaders['authorization'], 'Bearer binary-token');
});
