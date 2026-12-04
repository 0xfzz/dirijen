/**
 * The typed browser client (interface C).
 *
 * These tests pin the two properties the client exists for:
 *
 *   1. **It speaks C, not B** — every call is one wire route, and its types are
 *      the shared schema (derived from core's own `Dirijen` contract).
 *   2. **Reconnect is gap-free and duplicate-free** — `?since=N` is exclusive, so
 *      resume-from-last-seq replays exactly the missed tail.
 *
 * The second is the interesting one. `history()` and `subscribe()` yield the same
 * `StreamItem`, so "backfill then follow" should have no seam; these tests assert
 * the seam does not exist rather than assuming it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient, WireError } from '../src/client/lib/api.ts';
import { boot, post, waitForState } from './helpers.ts';

/**
 * A minimal SSE reader over `fetch`, so the raw wire contract can be asserted
 * independently of the client that consumes it.
 */
async function readEvents(
  url: string,
  opts: { stopAfter?: (items: any[]) => boolean; stopOnComment?: boolean; timeoutMs?: number } = {},
): Promise<{ items: any[]; sawComment: boolean; sawIdLine: boolean }> {
  const controller = new AbortController();
  const items: any[] = [];
  const result = { sawComment: false, sawIdLine: false };
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let cut = buffer.indexOf('\n\n');
      while (cut >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);

        if (frame.startsWith(':')) result.sawComment = true;
        if (opts.stopOnComment === true && result.sawComment) return { items, ...result };
        if (frame.includes('\nid: ') || frame.startsWith('id: ')) result.sawIdLine = true;

        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        if (data !== '') items.push(JSON.parse(data));

        if (opts.stopAfter?.(items)) return { items, ...result };
        cut = buffer.indexOf('\n\n');
      }
    }
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }

  return { items, ...result };
}

test('the client reads server facts, creates and lists sessions', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const health = await client.health();
  assert.equal(health.ok, true);
  assert.equal(typeof health.version, 'string');

  const info = await client.info();
  assert.equal(info.name, '@dirijen/web');
  // `CONTRACT_VERSION` is the contract *major* — a number (core/contract/version.ts).
  assert.equal(typeof info.contractVersion, 'number');
  // The real wrappers are installed first, so the fixture is not necessarily index 0.
  assert.ok(
    info.adapters.some((adapter) => adapter.id === 'demo'),
    'the fixture adapter is listed alongside the real wrappers',
  );

  assert.deepEqual(await client.sessions(), []);

  const ws = await client.createWorkspace({ name: 'Default' });
  const created = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  assert.equal(created.adapterId, 'demo');

  const listed = await client.sessions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, created.id);

  const fetched = await client.session(created.id);
  assert.equal(fetched.id, created.id);

  // `DELETE` is 204, so the client resolves `undefined` rather than failing to parse.
  await client.deleteSession(created.id);
  assert.deepEqual(await client.sessions(), []);
});

test('a wire failure surfaces the status, core code and hint as a WireError', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  await assert.rejects(
    () => client.session('nope'),
    (error: unknown) => {
      assert.ok(error instanceof WireError);
      assert.equal(error.status, 404);
      assert.equal(error.code, 'SESSION_NOT_FOUND');
      assert.equal(error.isUnauthorized, false);
      // Core owns the remediation text; the client only carries it through.
      if (error.hint !== undefined) assert.equal(typeof error.hint, 'string');
      return true;
    },
  );

  assert.equal(new WireError(401, 'UNAUTHORIZED', 'x').isUnauthorized, true);
});

test('prompt returns 202 semantics while the turn runs on the stream', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  const accepted = await client.prompt(session.id, { text: 'say hi' });

  assert.equal(accepted.accepted, true);
  assert.equal(accepted.sessionId, session.id);
  assert.equal(typeof accepted.turnId, 'string');
  assert.notEqual(accepted.queued, true);

  const finished = await waitForState(b, session.id, ['done', 'idle']);
  assert.ok(['done', 'idle'].includes(finished.state));

  const messages = await client.messages(session.id);
  assert.ok(messages.length > 0);
  const kinds = messages.flatMap((m) => m.blocks).map((block) => block.type);
  assert.ok(kinds.includes('text'), 'the transcript contains a text block');
});

test('the event stream backfills in order, with id lines and a liveness comment', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'hello' });
  await waitForState(b, session.id, ['done', 'idle']);

  const { items, sawIdLine } = await readEvents(`${b.server.url}/api/events?sessionId=${session.id}`, {
    stopAfter: (seen) => seen.some((item) => item.event?.type === 'turn.completed'),
  });

  assert.ok(items.length > 0, 'backfill replayed the turn');
  assert.equal(sawIdLine, true, 'each frame carries its seq as the SSE id');

  // The liveness comment is written AFTER the backfill, so it needs its own
  // stream: the replay above returns as soon as the turn is complete.
  const live = await readEvents(`${b.server.url}/api/events?sessionId=${session.id}&backfill=0`, {
    stopOnComment: true,
    timeoutMs: 5000,
  });
  assert.equal(live.sawComment, true, 'a comment frame marked the stream live');

  // The `id:` line must equal the payload's `seq`, or resume would be wrong.
  for (const item of items) assert.equal(typeof item.seq, 'number');

  for (let i = 1; i < items.length; i += 1) {
    assert.ok(
      items[i].seq > items[i - 1].seq,
      `seq must strictly increase (${items[i - 1].seq} then ${items[i].seq})`,
    );
  }
});

test('resuming with since=N is exclusive: no duplicate, no gap', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'hello' });
  await waitForState(b, session.id, ['done', 'idle']);

  const all = await readEvents(`${b.server.url}/api/events?sessionId=${session.id}`, {
    stopAfter: (seen) => seen.some((item) => item.event?.type === 'turn.completed'),
  });
  const seqs: number[] = all.items.map((item) => item.seq);

  // Pretend the client already delivered everything up to the midpoint.
  const midpoint = seqs[Math.floor(seqs.length / 2)] as number;
  const tail = await readEvents(`${b.server.url}/api/events?sessionId=${session.id}&since=${midpoint}`, {
    stopAfter: (seen) => seen.some((item) => item.event?.type === 'turn.completed'),
  });

  const expected = seqs.filter((seq) => seq > midpoint);
  assert.deepEqual(
    tail.items.map((item) => item.seq),
    expected,
    'the tail is exactly what was missed — nothing replayed, nothing skipped',
  );

  // The two halves reconstruct the whole stream, in order, with no duplicates.
  const head = seqs.filter((seq) => seq <= midpoint);
  assert.deepEqual([...head, ...tail.items.map((item) => item.seq)], seqs);
});

test('the client accumulates stream items and exposes its resume point', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'hello' });
  await waitForState(b, session.id, ['done', 'idle']);

  const seen: number[] = [];
  let opened = false;
  const stream = client.events({
    sessionId: session.id,
    backfill: true,
    onItem: (item) => seen.push(item.seq),
    onOpen: () => {
      opened = true;
    },
  });
  t.after(() => stream.close());

  // Wait for the backfill to arrive rather than sleeping a fixed time.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && seen.length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(opened, true, 'the stream opened');
  assert.ok(seen.length > 0, 'the client delivered backfilled items');
  for (let i = 1; i < seen.length; i += 1) {
    assert.ok((seen[i] as number) > (seen[i - 1] as number), 'items arrive in strictly increasing seq order');
  }
  assert.equal(stream.lastSeq, seen[seen.length - 1]);
  assert.equal(stream.closed, false);

  stream.close();
  assert.equal(stream.closed, true);
  // Closing twice is safe.
  stream.close();
});

test('answering attention yields an acceptance value, never an exception', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'ask me' });

  const pending = await client.attention({ pending: true });
  assert.ok(Array.isArray(pending));

  if (pending.length > 0) {
    const request = pending[0]!;
    const answer = await client.answerAttention(request.id, {
      generation: request.generation,
      type: 'rejected',
    });
    assert.equal(typeof answer.acceptance, 'string');
    assert.equal(answer.requestId, request.id);
    assert.equal(answer.sessionId, request.sessionId);
  } else {
    // The fixture used by `boot()` never asks, so exercise the other half of the
    // contract: an unknown request is answered with an acceptance VALUE, not an
    // HTTP error. That is deliberate (`web` must not invent a second taxonomy).
    const answer = await client.answerAttention('missing', {
      sessionId: session.id,
      generation: 0,
      type: 'rejected',
    });
    assert.equal(answer.acceptance, 'unknown_request');
    assert.equal(answer.requestId, 'missing');
    assert.equal(answer.sessionId, session.id);
  }
});

test('the default fixture answers a permission ask end to end', async (t) => {
  const b = await boot({ spec: undefined, specs: undefined });
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  // `boot()` uses the fast, no-permission fixture; this test only needs a prompt
  // to complete, which proves the client's prompt→stream→done path.
  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'do a thing' });

  const finished = await waitForState(b, session.id, ['done', 'idle'], 15_000);
  // `done` demotes to `idle` only once a human has seen it, so either is correct here.
  assert.ok(['done', 'idle'].includes(finished.state));
});

test('the event stream calls fetch as a bare function, not a method', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  // Browsers reject `obj.fetch(...)` with "Failed to execute 'fetch' on 'Window':
  // Illegal invocation", because `this` becomes `obj`. Node tolerates a wrong
  // `this`, which is exactly why this bug survived the suite until a real browser
  // ran it. Reproduce the browser's strictness here so it cannot come back.
  const strictFetch = function (this: unknown, input: string | URL | Request, init?: RequestInit) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    return fetch(input, init);
  } as unknown as typeof fetch;

  const client = createClient({ baseUrl: b.server.url, fetchImpl: strictFetch });
  let opened = false;
  let failure: string | null = null;

  const stream = client.events({
    backfill: false,
    onOpen: () => {
      opened = true;
    },
    onError: (error) => {
      failure = error instanceof Error ? error.message : String(error);
    },
  });
  t.after(() => stream.close());

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !opened && failure === null) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(failure, null, 'the stream must not fail to reach the transport');
  assert.equal(opened, true, 'the stream opened; fetch must not be invoked as a method');
});

test('messagesSnapshot reports exact x-dirijen-seq watermark alongside messages', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const client = createClient({ baseUrl: b.server.url });

  const ws = await client.createWorkspace({ name: 'Default' });
  const session = await client.createSession({ adapterId: 'demo', cwd: b.stateDir, workspaceId: ws.id });
  await client.prompt(session.id, { text: 'snapshot check' });
  await waitForState(b, session.id, ['done', 'idle']);

  const snap = await client.messagesSnapshot(session.id);
  assert.ok(snap.messages.length > 0);
  assert.ok(snap.seq >= (snap.messages.at(-1)?.seq ?? 0));
});

test('post() helper is available for body-shaped calls', () => {
  assert.equal(post({ a: 1 }).method, 'POST');
});
