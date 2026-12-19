import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAttachmentsApi,
  createClient,
  createEventsApi,
  createFilesApi,
  createGitApi,
  createHttpTransport,
  createLogsApi,
  createSessionApi,
  WireError,
} from '@dirijen/web-sdk/client';

test('HttpTransport normalizes baseUrl, injects bearer auth, invokes fetch unbound, and shapes WireError', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined; thisVal: unknown }> = [];

  async function mockFetch(
    this: unknown,
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init, thisVal: this });

    if (url.endsWith('/api/auth/refresh')) {
      return new Response(
        JSON.stringify({ error: { code: 'AUTH_INVALID_REFRESH', message: 'no refresh session' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/api/fail-json')) {
      return new Response(
        JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'bad token', hint: 'check token' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/api/fail-text')) {
      return new Response('plain error', { status: 500 });
    }
    if (url.endsWith('/api/empty')) {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/api/raw-json')) {
      return new Response('{"raw":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-dirijen-seq': '42' },
    });
  }

  const transport = createHttpTransport({
    baseUrl: 'https://example.test:8443/',
    token: 'tok/1+2',
    fetchImpl: mockFetch as unknown as typeof fetch,
  });

  assert.equal(transport.baseUrl, 'https://example.test:8443');

  const ok = await transport.call<{ ok: boolean }>('POST', '/api/ping', { hello: 'world' });
  assert.deepEqual(ok, { ok: true });
  assert.equal(calls[0]?.url, 'https://example.test:8443/api/ping');
  assert.equal(calls[0]?.thisVal, undefined);
  assert.deepEqual(calls[0]?.init?.headers, {
    authorization: 'Bearer tok/1+2',
    'content-type': 'application/json',
  });

  assert.equal(await transport.call('DELETE', '/api/empty'), undefined);
  assert.equal(await transport.call('GET', '/api/raw-json', undefined, true), '{"raw":true}');

  await assert.rejects(
    () => transport.call('GET', '/api/fail-json'),
    (err: unknown) => {
      assert.ok(err instanceof WireError);
      assert.equal(err.status, 401);
      assert.equal(err.code, 'UNAUTHORIZED');
      assert.equal(err.message, 'bad token');
      assert.equal(err.hint, 'check token');
      assert.equal(err.isUnauthorized, true);
      return true;
    },
  );

  await assert.rejects(
    () => transport.call('GET', '/api/fail-text'),
    (err: unknown) => {
      assert.ok(err instanceof WireError);
      assert.equal(err.status, 500);
      assert.equal(err.code, 'INTERNAL');
      assert.equal(err.message, 'plain error');
      return true;
    },
  );

  assert.equal(transport.tokenizedUrl(''), '');
  assert.equal(transport.tokenizedUrl('/api/a'), 'https://example.test:8443/api/a');
  assert.equal(transport.tokenizedUrl('/api/a?x=1'), 'https://example.test:8443/api/a?x=1');
  assert.equal(transport.tokenizedUrl('https://cdn.example/f.png'), 'https://cdn.example/f.png');
});

test('Segregated domain API adapters encode routes, query params, and snapshot headers', async () => {
  const seen: Array<{ method: string; url: string; contentType?: string }> = [];

  const transport = createHttpTransport({
    baseUrl: 'http://127.0.0.1:4321',
    token: 'secret',
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = init?.headers as Record<string, string> | undefined;
      seen.push({
        method: init?.method ?? 'GET',
        url,
        ...(headers?.['content-type'] !== undefined ? { contentType: headers['content-type'] } : {}),
      });
      if (url.includes('/messages')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'x-dirijen-seq': '99' },
        });
      }
      if (url.includes('/export')) {
        return new Response('{"exported":1}', { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch,
  });

  const files = createFilesApi(transport);
  await files.sessionFilesList('s/1', { path: 'src/dir', hidden: true });
  assert.equal(
    files.sessionFileDownloadUrl('s/1', 'src/a.txt', true),
    'http://127.0.0.1:4321/api/sessions/s%2F1/files/download?path=src%2Fa.txt&download=1',
  );

  const git = createGitApi(transport);
  await git.gitPatch('s/1', { mode: 'commit', commit: 'abc123', paths: ['a.ts', 'b.ts'] });

  const sessions = createSessionApi(transport);
  const snap = await sessions.messagesSnapshot('s/1', { limit: 10, roles: ['user', 'assistant'] });
  assert.equal(snap.seq, 99);
  assert.equal(await sessions.exportSession('s/1', 'json'), '{"exported":1}');

  const attachments = createAttachmentsApi(transport);
  const { attachmentUrl } = attachments;
  assert.equal(attachmentUrl('/api/attachments/1/raw'), 'http://127.0.0.1:4321/api/attachments/1/raw');
  const blob = new Blob(['hello'], { type: 'text/plain' });
  await attachments.uploadAttachment(blob, { name: 'note.txt' });

  assert.deepEqual(
    seen.map((entry) => entry.url.replace('http://127.0.0.1:4321', '')),
    [
      '/api/sessions/s%2F1/files?path=src%2Fdir&hidden=1',
      '/api/sessions/s%2F1/git/patch?mode=commit&commit=abc123&path=a.ts&path=b.ts',
      '/api/sessions/s%2F1/messages?limit=10&roles=user%2Cassistant',
      '/api/sessions/s%2F1/export?format=json',
      '/api/attachments?name=note.txt',
    ],
  );
  assert.equal(seen[4]?.contentType, blob.type);

  const fullClient = createClient({ baseUrl: 'http://127.0.0.1:4321' });
  assert.equal(fullClient.baseUrl, 'http://127.0.0.1:4321');
});

test('EventsApi keeps its resume cursor in the core sequence space across plugin frames', async () => {
  const encoder = new TextEncoder();
  const transport = createHttpTransport({
    baseUrl: 'http://127.0.0.1:4321',
    fetchImpl: (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"stream":"agent","seq":5,"event":{"type":"turn.started"}}\n\n'),
          );
          controller.enqueue(
            encoder.encode(
              'data: {"stream":"plugin","seq":1796643420147,"sessionId":"s1","pluginId":"pi-workflow","event":{"type":"workflow.todo"}}\n\n',
            ),
          );
          controller.enqueue(
            encoder.encode(
              'data: {"stream":"pane","seq":1796643420148,"paneId":"pane_1","event":{"type":"pane.updated","pane":{"id":"pane_1","name":"Live","sessionIds":[],"createdAt":0}}}\n\n',
            ),
          );
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch,
  });

  const eventsApi = createEventsApi(transport);
  await new Promise<void>((resolve) => {
    let seen = 0;
    const stream = eventsApi.events({
      sessionId: 's1',
      onItem: () => {
        seen += 1;
        if (seen < 3) return;
        // Plugin and pane frames are live-only; letting one move the cursor would
        // make the next reconnect ask for a seq far above every core event.
        assert.equal(stream.lastSeq, 5);
        stream.close();
        resolve();
      },
    });
  });
});

test('EventsApi and LogsApi track cursors across SSE frames without duplication', async () => {
  const urls: string[] = [];
  const encoder = new TextEncoder();

  const transport = createHttpTransport({
    baseUrl: 'http://127.0.0.1:4321',
    fetchImpl: (async (input: string | URL | Request) => {
      urls.push(typeof input === 'string' ? input : String(input));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"seq":7,"id":12}\n\n'));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch,
  });

  const eventsApi = createEventsApi(transport);
  const receivedEvents: number[] = [];
  await new Promise<void>((resolve) => {
    const stream = eventsApi.events({
      sessionId: 's1',
      backfill: false,
      onItem: (item) => {
        receivedEvents.push(item.seq);
        assert.equal(stream.lastSeq, 7);
        stream.close();
        assert.equal(stream.closed, true);
        resolve();
      },
    });
  });

  const logsApi = createLogsApi(transport);
  const receivedLogs: number[] = [];
  await new Promise<void>((resolve) => {
    const stream = logsApi.logStream({
      limit: 50,
      level: 'info',
      onEntry: (entry) => {
        receivedLogs.push(entry.id);
        assert.equal(stream.lastSeq, 12);
        stream.close();
        resolve();
      },
    });
  });

  assert.deepEqual(receivedEvents, [7]);
  assert.deepEqual(receivedLogs, [12]);
  assert.equal(urls[0], 'http://127.0.0.1:4321/api/events?sessionId=s1&backfill=0');
  assert.equal(urls[1], 'http://127.0.0.1:4321/api/logs/stream?level=info&limit=50');
});

test('HttpTransport performs single-flight token refresh and retries concurrent 401 calls once', async () => {
  let refreshCount = 0;
  let currentToken = 'stale-token';

  const transport = createHttpTransport({
    baseUrl: 'https://example.test',
    token: currentToken,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        currentToken = 'fresh-token';
        return new Response(
          JSON.stringify({
            accessToken: 'fresh-token',
            expiresAt: Date.now() + 900_000,
            expiresInSeconds: 900,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.['authorization'] !== 'Bearer fresh-token') {
        return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: url.split('/').pop() }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  });

  const [a, b] = await Promise.all([
    transport.call<{ ok: string }>('GET', '/api/one'),
    transport.call<{ ok: string }>('GET', '/api/two'),
  ]);

  assert.equal(refreshCount, 1, 'concurrent 401s must deduplicate into one single-flight refresh');
  assert.deepEqual(a, { ok: 'one' });
  assert.deepEqual(b, { ok: 'two' });
});
