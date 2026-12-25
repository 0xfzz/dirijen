import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import { createClient, createHttpTransport, WireError } from '../src/client/index.ts';
import {
  messagesDecoder,
  sessionDecoder,
  sessionDraftDecoder,
} from '../src/client/runtime/wire-core-schemas.ts';
import { schemaDecoder, WireDecodeError } from '../src/client/runtime/wire-decode.ts';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('typed call rejects malformed JSON shapes and non-JSON success bodies', async () => {
  const transport = createHttpTransport({
    fetchImpl: (async (input) => {
      const url = String(input);
      if (url.endsWith('/bad-shape')) return jsonResponse({ nope: true });
      if (url.endsWith('/bad-json')) return new Response('<html>proxy</html>', { status: 200 });
      if (url.endsWith('/ok')) return jsonResponse({ id: 'x' });
      throw new Error('unexpected');
    }) as typeof fetch,
  });
  const okDecoder = schemaDecoder(v.object({ id: v.string() }));

  assert.deepEqual(await transport.call('GET', '/ok', undefined, undefined, { decode: okDecoder }), {
    id: 'x',
  });
  await assert.rejects(
    () => transport.call('GET', '/bad-shape', undefined, undefined, { decode: okDecoder }),
    (error: unknown) =>
      error instanceof WireError && error.code === 'INVALID_RESPONSE' && error.status === 200,
  );
  await assert.rejects(
    () => transport.call('GET', '/bad-json', undefined, undefined, { decode: okDecoder }),
    (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
  );
  // Untyped callers receive raw parsed JSON as unknown; malformed JSON still fails.
  assert.deepEqual(await transport.call('GET', '/ok'), { id: 'x' });
  await assert.rejects(
    () => transport.call('GET', '/bad-json'),
    (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
  );
});

test('wire decoders report useful paths and domain API rejects invalid session rows', async () => {
  const decoder = schemaDecoder(v.object({ nested: v.object({ id: v.string() }) }));
  assert.throws(
    () => decoder({ nested: {} }),
    (error: unknown) => {
      return error instanceof WireDecodeError && error.message.includes('nested.id');
    },
  );
  assert.throws(() => sessionDecoder({ id: 's' }), WireDecodeError);

  const client = createClient({
    fetchImpl: (async () => jsonResponse([{ id: 'only-an-id' }])) as typeof fetch,
  });
  await assert.rejects(
    () => client.sessions(),
    (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
  );
});

test('auth refresh and login validate response shapes and invalidate invalid refresh', async () => {
  const token: string | null = 'tok';
  let unauth = 0;
  const transport = createHttpTransport({
    token,
    fetchImpl: (async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) return jsonResponse({ accessToken: 42 });
      if (url.endsWith('/api/auth/status')) return jsonResponse({ authEnabled: true, authenticated: 'yes' });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
    onUnauthenticated: () => {
      unauth += 1;
    },
  });
  assert.equal(await transport.refreshSession({ silent: false }), false);
  assert.equal(unauth, 1);
  assert.equal(transport.sessionId(), null);
  await assert.rejects(
    () =>
      transport.call('GET', '/api/auth/status', undefined, undefined, {
        decode: (value: unknown) => {
          const decoder = schemaDecoder(v.object({ authEnabled: v.boolean(), authenticated: v.boolean() }));
          return decoder(value);
        },
      }),
    (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
  );

  const client = createClient({
    fetchImpl: (async () =>
      jsonResponse({ accessToken: null, expiresAt: 'never', expiresInSeconds: 1 })) as typeof fetch,
  });
  await assert.rejects(
    () => client.login('pw'),
    (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
  );
  void token;
});

test('SSE decoding ignores malformed frames and invalid cursors while delivering valid items', async () => {
  const encoder = new TextEncoder();
  const transport = createHttpTransport({
    fetchImpl: (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"seq":"bad"}\n\n'));
          controller.enqueue(encoder.encode('data: {"seq":4}\n\n'));
          controller.enqueue(encoder.encode('data: {"seq":"4"}\n\n'));
          controller.enqueue(encoder.encode('data: [1,2,3]\n\n'));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch,
  });
  const decoder = schemaDecoder(v.object({ seq: v.number() }));
  const items = await new Promise<number[]>((resolve) => {
    const seen: number[] = [];
    const stream = transport.openSseStream<{ seq: number }>({
      buildUrl: () => '/sse',
      decode: (value) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value) && 'seq' in value) {
          return decoder(value);
        }
        throw new WireDecodeError('not an item');
      },
      cursorOf: (item) => item.seq,
      onItem: (item) => {
        seen.push(item.seq);
        if (seen.length === 1) {
          assert.equal(stream.lastSeq, 4);
          stream.close();
          resolve(seen);
        }
      },
    });
  });
  assert.deepEqual(items, [4]);
});

test('message decoding accepts display prompt references without draft-only serialized text', () => {
  const messages = messagesDecoder([
    {
      id: 'm1',
      sessionId: 's1',
      seq: 1,
      at: 1,
      role: 'user',
      blocks: [],
      promptReferences: [
        {
          id: 'ref-1',
          kind: 'file',
          name: 'app.ts',
          detail: '/workspace/app.ts:1-2',
          path: '/workspace/app.ts',
          relPath: 'app.ts',
          range: { start: 1, end: 2 },
        },
      ],
    },
  ]);
  assert.equal(messages[0]?.promptReferences?.[0]?.name, 'app.ts');
  assert.equal(messages[0]?.promptReferences?.[0]?.relPath, 'app.ts');
  assert.equal(messages[0]?.promptReferences?.[0]?.serialized, undefined);
});

test('draft references decode every PromptReference contract field', () => {
  const reference = {
    id: 'ref-1',
    kind: 'agent-profile',
    name: 'backend',
    detail: 'backend (profile backend-coder, adapter-a:coder-model, standard)',
    token: '@spawn:backend-coder',
    path: 'backend-coder',
    serialized: 'backend',
    sessionId: 'ses_peer',
    adapterId: 'adapter-a',
    excerpt: 'short excerpt',
    profileId: 'backend-coder',
    model: null,
    costTier: 'standard',
    agentOptions: {
      role: 'Implementer',
      name: 'backend',
      workspaceMode: 'shared',
      dependsOn: ['ses_peer'],
      includeDirty: true,
      maxCostTier: 'frontier',
      autoSettle: 'on_turn_end',
    },
    data: { source: 'catalog' },
  };
  const draft = sessionDraftDecoder({
    sessionId: 's1',
    text: 'handoff @spawn:backend-coder',
    updatedAt: 1,
    references: [reference],
  });
  assert.deepEqual(draft.references[0], reference);
  assert.throws(
    () =>
      sessionDraftDecoder({
        sessionId: 's1',
        text: '',
        updatedAt: 1,
        references: [{ ...reference, agentOptions: { workspaceMode: 'teleport' } }],
      }),
    WireDecodeError,
  );
});
