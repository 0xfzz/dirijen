/** Per-request deadlines: a stalled network must settle, never spin. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpTransport, WireError, withDeadline } from '../src/client/runtime/http-transport.ts';

/** A fetch that never settles on its own but honors the abort signal. */
function hangingFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('aborted', 'AbortError'));
    });
  });
}

test('withDeadline distinguishes deadline expiry from parent abort', async () => {
  const byDeadline = withDeadline(20);
  const deadlineOutcome = await new Promise<string>((resolve) => {
    byDeadline.signal.addEventListener('abort', () => resolve(byDeadline.timedOut() ? 'timeout' : 'parent'));
  });
  assert.equal(deadlineOutcome, 'timeout');
  byDeadline.cleanup();

  const parent = new AbortController();
  const byParent = withDeadline(10_000, parent.signal);
  parent.abort();
  assert.equal(byParent.signal.aborted, true);
  assert.equal(byParent.timedOut(), false);
  byParent.cleanup();
});

test('withDeadline propagates the parent abort reason', async () => {
  const reason = new Error('session switched');
  const parent = new AbortController();
  const handle = withDeadline(10_000, parent.signal);
  parent.abort(reason);
  assert.equal(handle.signal.aborted, true);
  assert.equal(handle.signal.reason, reason);
  assert.equal(handle.timedOut(), false);
  handle.cleanup();

  // Already-aborted parent: reason propagates immediately, not generic.
  const preAborted = new AbortController();
  preAborted.abort(reason);
  const late = withDeadline(10_000, preAborted.signal);
  assert.equal(late.signal.reason, reason);
  late.cleanup();
});

test('transport call times out with a TIMEOUT WireError instead of hanging', async () => {
  const transport = createHttpTransport({ fetchImpl: hangingFetch, requestTimeoutMs: 30 });
  const started = Date.now();
  await assert.rejects(transport.call('GET', '/api/sessions'), (error: unknown) => {
    assert.ok(error instanceof WireError);
    assert.equal(error.code, 'TIMEOUT');
    assert.equal(error.status, 0);
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'timeout must settle promptly');
});

test('a fast success is unaffected by the deadline', async () => {
  const transport = createHttpTransport({
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    requestTimeoutMs: 30,
  });
  assert.deepEqual(await transport.call('GET', '/api/health'), { ok: true });
});

/**
 * A fetch whose headers arrive immediately but whose body stalls after a
 * partial chunk, settling only when the request signal aborts (like a real
 * fetch aborting its body stream). Captures the signal + a started barrier
 * so tests can abort a parent mid-body deterministically.
 */
function stalledBodyFetch(captured: { signal?: AbortSignal; started?: Promise<void> }): typeof fetch {
  let markStarted: () => void = () => {};
  captured.started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    captured.signal = init?.signal ?? undefined;
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'));
        signal?.addEventListener(
          'abort',
          () => controller.error(signal.reason ?? new DOMException('aborted', 'AbortError')),
          { once: true },
        );
        markStarted();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

test('transport call times out when the response BODY stalls after headers', async () => {
  const captured: { signal?: AbortSignal; started?: Promise<void> } = {};
  const transport = createHttpTransport({ fetchImpl: stalledBodyFetch(captured), requestTimeoutMs: 40 });
  const started = Date.now();
  await assert.rejects(transport.call('GET', '/api/sessions'), (error: unknown) => {
    assert.ok(error instanceof WireError);
    assert.equal(error.code, 'TIMEOUT');
    assert.equal(error.status, 0);
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'stalled body must settle at the deadline');
  assert.equal(captured.signal?.aborted, true, 'deadline must abort the fetch signal during body read');
});

test('parent abort during the body read propagates as an abort, not TIMEOUT', async () => {
  const captured: { signal?: AbortSignal; started?: Promise<void> } = {};
  const transport = createHttpTransport({ fetchImpl: stalledBodyFetch(captured), requestTimeoutMs: 10_000 });
  const parent = new AbortController();
  const started = Date.now();
  const pending = transport.call('GET', '/api/sessions', undefined, false, { signal: parent.signal });
  await captured.started;
  parent.abort();
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(!(error instanceof WireError), 'parent abort must not be shaped as TIMEOUT');
    assert.equal((error as { name?: string }).name, 'AbortError');
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'parent abort must settle promptly');
});

test('parent abort with a custom reason during the body read surfaces that reason', async () => {
  const captured: { signal?: AbortSignal; started?: Promise<void> } = {};
  const transport = createHttpTransport({ fetchImpl: stalledBodyFetch(captured), requestTimeoutMs: 10_000 });
  const parent = new AbortController();
  const reason = new Error('pane closed');
  const pending = transport.call('GET', '/api/sessions', undefined, false, { signal: parent.signal });
  await captured.started;
  parent.abort(reason);
  await assert.rejects(pending, (error: unknown) => {
    assert.equal(error, reason, 'the parent abort reason must propagate unchanged, not a generic AbortError');
    return true;
  });
});

test('upload times out when the response body stalls', async () => {
  const captured: { signal?: AbortSignal; started?: Promise<void> } = {};
  const transport = createHttpTransport({ fetchImpl: stalledBodyFetch(captured), uploadTimeoutMs: 40 });
  const started = Date.now();
  await assert.rejects(
    transport.upload('/api/attachments', new Blob(['x'], { type: 'text/plain' }), 'text/plain'),
    (error: unknown) => {
      assert.ok(error instanceof WireError);
      assert.equal(error.code, 'TIMEOUT');
      assert.equal(error.status, 0);
      return true;
    },
  );
  assert.ok(Date.now() - started < 2000, 'stalled upload body must settle at the deadline');
});

test('sessionId exposes the unverified sid claim of the current access token', () => {
  const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwtWithSid = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: 'owner', sid: 'family-synthetic-1' })}.sig`;
  const jwtWithoutSid = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: 'owner' })}.sig`;

  const transport = createHttpTransport({ token: jwtWithSid });
  assert.equal(transport.sessionId(), 'family-synthetic-1');

  // Opaque (non-JWT) and sid-less tokens have no usable session id.
  transport.setAccessToken('opaque-not-a-jwt', Date.now() + 1000);
  assert.equal(transport.sessionId(), null);
  transport.setAccessToken(jwtWithoutSid, Date.now() + 1000);
  assert.equal(transport.sessionId(), null);

  transport.setAccessToken(jwtWithSid, Date.now() + 1000);
  assert.equal(transport.sessionId(), 'family-synthetic-1');
  transport.notifyLoggedOut();
  assert.equal(transport.sessionId(), null);
});

test('openBinaryStream retries once after 401 refresh with shared URL/auth handling', async () => {
  let attempts = 0;
  let refreshes = 0;
  const transport = createHttpTransport({
    baseUrl: 'http://localhost/',
    token: 'tok_old',
    fetchImpl: (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/refresh')) {
        refreshes += 1;
        return new Response(JSON.stringify({ accessToken: 'tok_new', expiresAt: Date.now() + 60_000 }), {
          status: 200,
        });
      }
      if (url === 'http://localhost/api/plugins/demo/stream') {
        attempts += 1;
        if (attempts === 1) return new Response('unauthorized', { status: 401 });
        const auth = new Headers(init?.headers).get('authorization');
        assert.equal(auth, 'Bearer tok_new');
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }
      return new Response('missing', { status: 404 });
    }) as typeof fetch,
  });

  const response = await transport.openBinaryStream('/api/plugins/demo/stream');
  assert.equal(response.status, 200);
  assert.equal(attempts, 2);
  assert.equal(refreshes, 1);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
});

test('session refresh settles false when the refresh body stalls', async () => {
  const captured: { signal?: AbortSignal; started?: Promise<void> } = {};
  const transport = createHttpTransport({ fetchImpl: stalledBodyFetch(captured), requestTimeoutMs: 40 });
  const started = Date.now();
  assert.equal(await transport.refreshSession({ silent: true }), false);
  assert.ok(Date.now() - started < 2000, 'stalled refresh body must settle at the deadline');
});
