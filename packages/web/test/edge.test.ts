/**
 * Real-world edge cases: the things a browser, a flaky harness and an impatient
 * user actually do. Same rules as `wire.test.ts` — real HTTP, real core, real
 * child process — so a pass here means the LIBRARY is usable, not just the sample.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { demoSpec } from './fixtures/spec.ts';
import {
  type Booted,
  boot,
  createTestSession,
  ensureTestWorkspace,
  post,
  subscribe,
  waitForState,
} from './helpers.ts';

const quiet = { fast: true, noPermission: true } as const;

async function newSession(b: Booted, adapterId = 'demo'): Promise<string> {
  const created = await createTestSession(b, { adapterId, cwd: process.cwd() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.id;
}

const prompt = (b: Booted, id: string, text = 'go') => b.call(`/api/sessions/${id}/prompt`, post({ text }));

const textOf = (messages: any[]): string =>
  messages
    .filter((m) => m.role === 'assistant')
    .flatMap((m) => m.blocks)
    .filter((block: any) => block.type === 'text')
    .map((block: any) => block.text)
    .join('');

// --- a harness that misbehaves ------------------------------------------------

test('a harness that fails is reported as failed, not as success', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, fail: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  await prompt(b, id);
  const session = await waitForState(b, id, ['errored', 'done', 'idle']);
  assert.equal(session.state, 'errored', 'a fatal harness error must not look like success');

  const messages = await b.call(`/api/sessions/${id}/messages`);
  const blocks = messages.body.flatMap((m: any) => m.blocks);
  assert.ok(
    blocks.some((x: any) => x.type === 'error'),
    'the error is visible in the thread',
  );
});

test('a harness that dies mid-turn leaves an errored session, not a hung one', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, crash: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  await prompt(b, id);
  const session = await waitForState(b, id, ['errored', 'done']);
  assert.equal(session.state, 'errored');

  // And the session is still usable afterwards: the failure is per-turn.
  const again = await prompt(b, id, 'retry');
  assert.equal(again.status, 202, 'an errored session accepts another prompt');
});

test('garbage on the harness stdout does not poison the turn', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, garbage: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  await prompt(b, id);
  await waitForState(b, id, ['done']);

  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.match(textOf(messages.body), /TypeScript files/, 'the real text survived the noise');
});

test('a huge delta streams through intact', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, huge: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id);
  await waitForState(b, id, ['done']);

  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.ok(textOf(messages.body).length >= 512 * 1024, 'no byte of the delta was dropped');
  const frame = await events.waitFor(
    (item) => item.event?.type === 'text.delta' && item.event.text.length >= 512 * 1024,
  );
  assert.ok(frame, 'a single SSE frame carried the whole delta');
});

test('multi-byte text survives the pipe and the projection', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, unicode: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  await prompt(b, id, 'héllo — 日本語 🙂');
  await waitForState(b, id, ['done']);

  const messages = await b.call(`/api/sessions/${id}/messages`);
  const reply = textOf(messages.body);
  for (const piece of ['日本語', '🙂', '👨‍👩‍👧', 'ñ']) assert.ok(reply.includes(piece), `lost ${piece}`);
  assert.equal(messages.body[0].blocks[0].text, 'héllo — 日本語 🙂', 'the prompt round-trips too');
});

// --- control: interrupt, timeout, steer --------------------------------------

test('interrupt ends a hung turn promptly', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  await prompt(b, id);
  await waitForState(b, id, ['working']);

  const stopped = await b.call(`/api/sessions/${id}/interrupt`, post({}));
  assert.equal(stopped.status, 202);
  const session = await waitForState(b, id, ['cancelled', 'idle', 'done', 'errored'], 8000);
  assert.notEqual(session.state, 'working', 'the turn really ended');
});

test('interrupting an idle session is harmless', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  const reply = await b.call(`/api/sessions/${id}/interrupt`, post({}));
  assert.ok([202, 409].includes(reply.status), `unexpected ${reply.status}`);
  const session = await b.call(`/api/sessions/${id}`);
  assert.equal(session.body.state, 'idle');
});

test('a second prompt while one is running is refused, not queued silently', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  assert.equal((await prompt(b, id, 'first')).status, 202);
  await waitForState(b, id, ['working']);

  const second = await prompt(b, id, 'second');
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error.code, 'INVALID_STATE');

  await b.call(`/api/sessions/${id}/interrupt`, post({}));
});

test('an unanswered request times out instead of holding the turn forever', async (t) => {
  // `timeoutMs` bounds the wait for an ANSWER, not the harness's own runtime.
  const b = await boot({ spec: demoSpec({ fast: true }), turnTimeoutMs: 400 });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id);
  await events.waitFor((item) => item.event?.type === 'permission.request');
  const session = await waitForState(b, id, ['done', 'errored', 'cancelled'], 8000);
  assert.notEqual(session.state, 'blocked', 'the stuck approval did not wedge the session');

  const pending = await b.call(`/api/attention?sessionId=${id}&pending=true`);
  assert.equal(pending.body.length, 0, 'the expired card is gone');
});

// --- many things at once ------------------------------------------------------

test('independent sessions run side by side without crosstalk', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());

  const ids = await Promise.all(Array.from({ length: 6 }, () => newSession(b)));
  await Promise.all(ids.map((id, i) => prompt(b, id, `unique-marker-${i}`)));
  await Promise.all(ids.map((id) => waitForState(b, id, ['done'])));

  for (const [i, id] of ids.entries()) {
    const messages = await b.call(`/api/sessions/${id}/messages`);
    const users = messages.body.filter((m: any) => m.role === 'user');
    assert.equal(users.length, 1);
    assert.equal(users[0].blocks[0].text, `unique-marker-${i}`, 'each thread holds only its own prompt');
  }
});

test('a session-scoped stream shows only that session', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const [a, c] = [await newSession(b), await newSession(b)];
  const scoped = subscribe(b.server.url, `backfill=0&sessionId=${a}`);
  t.after(() => scoped.close());

  await Promise.all([prompt(b, a), prompt(b, c)]);
  await scoped.waitFor((item) => item.event?.type === 'turn.completed');
  await waitForState(b, c, ['done']);

  assert.ok(scoped.items.length > 0);
  assert.ok(
    scoped.items.every((item) => item.sessionId === a),
    'nothing from the other session leaked in',
  );
});

test('several subscribers each get the whole stream', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const subs = [subscribe(b.server.url), subscribe(b.server.url), subscribe(b.server.url)];
  t.after(() =>
    subs.forEach((s) => {
      s.close();
    }),
  );

  await prompt(b, id);
  for (const sub of subs) await sub.waitFor((item) => item.event?.type === 'turn.completed');

  const counts = subs.map((s) => s.items.filter((i) => i.sessionId === id).length);
  assert.equal(new Set(counts).size, 1, `subscribers disagree: ${counts}`);
});

// --- reconnect and restart ----------------------------------------------------

test('a reconnect with Last-Event-ID replays only what was missed, in order', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const first = subscribe(b.server.url, `backfill=0&sessionId=${id}`);
  await prompt(b, id);
  await waitForState(b, id, ['done']);
  await first.waitFor((item) => item.event?.type === 'turn.completed');
  first.close();

  const cut = first.items[Math.floor(first.items.length / 2)].seq;
  const res = await b.fetch(`/api/events?sessionId=${id}`, { headers: { 'last-event-id': String(cut) } });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('turn.completed')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  await reader.cancel();

  const seqs = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
  assert.ok(seqs.length > 0);
  assert.ok(
    seqs.every((s) => s > cut),
    'nothing at or before the cut is repeated',
  );
  assert.deepEqual(
    seqs,
    [...seqs].sort((x, y) => x - y),
    'in order',
  );
  assert.equal(new Set(seqs).size, seqs.length, 'no duplicates');
});

test('an invalid `since` is a 400, not a hung stream', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const reply = await b.call('/api/events?since=banana');
  assert.equal(reply.status, 400);
  assert.equal(reply.body.error.code, 'INVALID_QUERY');
});

test('a restart keeps every conversation and the transcript', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-restart-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const one = await boot({ spec: demoSpec(quiet), stateDir });
  const id = await newSession(one);
  await prompt(one, id, 'remember me');
  await waitForState(one, id, ['done']);
  await one.dispose();

  const two = await boot({ spec: demoSpec(quiet), stateDir });
  t.after(() => two.dispose());

  const listed = await two.call('/api/sessions');
  assert.ok(
    listed.body.some((s: any) => s.id === id),
    'the session survived',
  );
  const messages = await two.call(`/api/sessions/${id}/messages`);
  assert.equal(messages.body[0].blocks[0].text, 'remember me');

  // And it is still a live conversation, not a museum piece.
  const resumed = await prompt(two, id, 'and again');
  assert.equal(resumed.status, 202, JSON.stringify(resumed.body));
  await waitForState(two, id, ['done']);
});

test('a session that was running when the server died does not come back working', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-crash-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const one = await boot({ spec: demoSpec({ ...quiet, hang: true }), stateDir });
  const id = await newSession(one);
  await prompt(one, id);
  await waitForState(one, id, ['working']);
  await one.dispose();

  const two = await boot({ spec: demoSpec({ ...quiet, hang: true }), stateDir });
  t.after(() => two.dispose());
  const session = await two.call(`/api/sessions/${id}`);
  assert.notEqual(session.body.state, 'working', 'nothing from a dead process is still true');
});

// --- attention, harder --------------------------------------------------------

test('a turn-ending question is answered by the NEXT prompt', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, askQuestion: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id, 'set up storage');
  const raised = await events.waitFor((item) => item.event?.type === 'permission.request');
  assert.equal(raised.event.request.kind, 'question');
  assert.equal(raised.event.request.questions[0].options.length, 2);

  const session = await waitForState(b, id, ['blocked', 'done', 'idle']);
  assert.notEqual(session.state, 'working', 'the turn ended; it did not hang on the question');
});

test('answering a turn-ending question while the turn is still running queues the follow-up turn', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, askQuestion: true, askDelay: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id, 'set up storage');
  const raised = await events.waitFor((item) => item.event?.type === 'permission.request');

  // Answer immediately while the first turn is still finishing (`session.state === 'working'`).
  const reply = await b.call(
    `/api/attention/${raised.event.request.id}/answer`,
    post({ type: 'answers', values: { q1: 'sqlite' } }),
  );
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.acceptance, 'accepted');

  // Wait for the queued follow-up turn to run (`SQLite` user message) and finish.
  await events.waitFor((item) => item.event?.type === 'permission.request');
  await waitForState(b, id, ['blocked', 'done', 'idle']);
  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.ok(
    messages.body.some(
      (m: { role: string; blocks: Array<{ type: string; text?: string }> }) =>
        m.role === 'user' && m.blocks.some((bl) => bl.type === 'text' && bl.text === 'SQLite'),
    ),
    'queued answer was submitted as the follow-up user prompt',
  );
});

test('rejecting a request is a real answer the harness acts on', async (t) => {
  const b = await boot({ spec: demoSpec({ fast: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id);
  const raised = await events.waitFor((item) => item.event?.type === 'permission.request');
  const reply = await b.call(
    `/api/attention/${raised.event.request.id}/answer`,
    post({ type: 'selected', optionId: 'reject' }),
  );
  assert.equal(reply.body.acceptance, 'accepted', 'sessionId and generation were looked up');

  await waitForState(b, id, ['done']);
  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.match(textOf(messages.body), /leaving the files alone/);
});

test('interrupting while blocked on a request ends the turn and clears the card', async (t) => {
  const b = await boot({ spec: demoSpec({ fast: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await prompt(b, id);
  await events.waitFor((item) => item.event?.type === 'permission.request');
  await waitForState(b, id, ['blocked']);

  await b.call(`/api/sessions/${id}/interrupt`, post({}));
  const session = await waitForState(b, id, ['cancelled', 'idle', 'done', 'errored']);
  assert.notEqual(session.state, 'blocked');

  const pending = await b.call(`/api/attention?sessionId=${id}&pending=true`);
  assert.equal(pending.body.length, 0, 'no orphaned card is left for the UI');
});

test('answering an unknown request is a 400, and a bad outcome is a 400', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const unknown = await b.call('/api/attention/nope/answer', post({ type: 'cancelled' }));
  assert.equal(unknown.status, 400);
  assert.equal((unknown.body as { error?: { code?: string } }).error?.code, 'ATTENTION_INVALID');

  const id = await newSession(b);
  const bad = await b.call('/api/attention/nope/answer', post({ sessionId: id, type: 'explode' }));
  assert.equal(bad.status, 400);
});

// --- hostile and sloppy input -------------------------------------------------

test('malformed requests get a clear 4xx, never a 500 or a crash', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);
  const wsId = await ensureTestWorkspace(b);

  const cases: Array<[string, string, RequestInit, number]> = [
    ['invalid JSON', '/api/sessions', { method: 'POST', body: '{nope' }, 400],
    ['array body', '/api/sessions', { method: 'POST', body: '[]' }, 400],
    ['wrong type', '/api/sessions', post({ adapterId: 42, cwd: process.cwd(), workspaceId: wsId }), 400],
    [
      'relative-looking cwd that is missing',
      '/api/sessions',
      post({ adapterId: 'demo', cwd: '/definitely/not/here', workspaceId: wsId }),
      400,
    ],
    [
      'unknown adapter',
      '/api/sessions',
      post({ adapterId: 'ghost', cwd: process.cwd(), workspaceId: wsId }),
      404,
    ],
    [
      'bad onNoAnswer',
      '/api/sessions',
      post({ adapterId: 'demo', cwd: process.cwd(), workspaceId: wsId, onNoAnswer: 'maybe' }),
      400,
    ],
    ['negative timeout', `/api/sessions/${id}/prompt`, post({ text: 'x', timeoutMs: -5 }), 400],
    ['NaN timeout', `/api/sessions/${id}/prompt`, post({ text: 'x', timeoutMs: 'soon' }), 400],
    ['whitespace prompt', `/api/sessions/${id}/prompt`, post({ text: '   ' }), 400],
    ['non-string prompt', `/api/sessions/${id}/prompt`, post({ text: { a: 1 } }), 400],
    ['bad model', `/api/sessions/${id}/model`, post({ model: 7 }), 400],
    ['wrong method', `/api/sessions/${id}`, { method: 'PUT', body: '{}' }, 404],
  ];
  for (const [name, path, init, expected] of cases) {
    const reply = await b.call(path, init);
    assert.equal(reply.status, expected, `${name}: got ${reply.status} ${JSON.stringify(reply.body)}`);
    assert.ok(reply.body?.error?.code, `${name}: the error has a code`);
  }
  assert.equal((await b.call('/api/health')).status, 200, 'the server survived all of it');
});

test('an oversized body is rejected with 413', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);
  const reply = await prompt(b, id, 'x'.repeat(2 * 1024 * 1024));
  assert.equal(reply.status, 413);
  assert.equal(reply.body.error.code, 'BODY_TOO_LARGE');
});

test('ids with odd characters are handled as data', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  for (const odd of ['../etc/passwd', '%00', '%2e%2e%2f', 'a b', 'ü', '<script>', "'; DROP TABLE"]) {
    const reply = await b.call(`/api/sessions/${encodeURIComponent(odd)}`);
    assert.equal(reply.status, 404, `${odd} -> ${reply.status}`);
    assert.ok(!JSON.stringify(reply.body).includes('<script>') || reply.status === 404);
  }
});

test('a prompt full of control characters and markup is stored verbatim', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  // `\u0024{...}` is a literal `${...}`: this payload exists to prove a prompt
  // containing template syntax reaches the harness as text, not as code.
  const nasty = '<img src=x onerror=alert(1)>\u001b[31m\n\t\u0024{process.exit()} `rm -rf /` \u2028';

  assert.equal((await prompt(b, id, nasty)).status, 202);
  await waitForState(b, id, ['done']);
  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.equal(messages.body[0].blocks[0].text, nasty, 'no stripping, no execution');
});

test('a NUL byte in a prompt is refused up front, not after a 202', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  const reply = await prompt(b, id, 'a\u0000b');
  assert.ok(reply.status >= 400 && reply.status < 500, `got ${reply.status}`);
  const session = await b.call(`/api/sessions/${id}`);
  assert.equal(session.body.state, 'idle', 'the refusal did not move the session into a turn');
});

test('credentials are not accepted via query string or raw bearer passphrase and never leak', async (t) => {
  const b = await boot({ password: 's3cret-password' });
  t.after(() => b.dispose());

  const raw = await fetch(`${b.server.url}/api/health`);
  assert.equal(raw.status, 401);

  // Raw passphrase is only accepted at `/api/auth/login`, never directly as Bearer.
  const rawPassphraseBearer = await fetch(`${b.server.url}/api/health`, {
    headers: { authorization: 'Bearer s3cret-password' },
  });
  assert.equal(rawPassphraseBearer.status, 401);

  // Query-string tokens are never accepted and never reflected.
  const viaQuery = await fetch(`${b.server.url}/api/health?token=${encodeURIComponent(b.accessToken ?? '')}`);
  assert.equal(viaQuery.status, 401);
  assert.ok(!(await viaQuery.text()).includes('s3cret-password'));

  // Issued short-lived JWT Bearer token IS accepted cleanly.
  const authed = await fetch(`${b.server.url}/api/health`, {
    headers: { authorization: `Bearer ${b.accessToken}` },
  });
  assert.equal(authed.status, 200);
});

// --- the rest of interface B --------------------------------------------------

test('a model can be set, read back and cleared', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  const set = await b.call(`/api/sessions/${id}/model`, post({ model: 'demo-2' }));
  assert.equal(set.status, 200);
  assert.equal(set.body.model, 'demo-2');

  await prompt(b, id);
  await waitForState(b, id, ['done']);
  const after = await b.call(`/api/sessions/${id}`);
  assert.equal(after.body.activeModel, 'demo-2', 'the harness reported the model it was given');

  const cleared = await b.call(`/api/sessions/${id}/model`, post({ model: null }));
  assert.ok(!cleared.body.model, 'null returns to the harness default');
});

test('usage telemetry is live session state, not just a transcript block', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url, `sessionId=${id}&backfill=0`, b.accessToken);
  t.after(() => events.close());

  await prompt(b, id);
  const seen = await events.waitFor((item) => item.event?.type === 'usage');
  assert.equal(seen.stream, 'agent', 'the same event the transcript folds is on the wire');

  const after = await b.call(`/api/sessions/${id}`);
  assert.equal(after.body.usage?.inputTokens, seen.event.inputTokens);
  assert.equal(after.body.usage?.outputTokens, seen.event.outputTokens);
});

test('listing filters narrow the result', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const done = await newSession(b);
  const idle = await newSession(b);
  await prompt(b, done);
  await waitForState(b, done, ['done']);

  const onlyDone = await b.call('/api/sessions?state=done');
  assert.deepEqual(
    onlyDone.body.map((s: any) => s.id),
    [done],
  );
  const onlyIdle = await b.call('/api/sessions?state=idle');
  assert.ok(onlyIdle.body.some((s: any) => s.id === idle));
  assert.equal((await b.call('/api/sessions?adapterId=ghost')).body.length, 0);
});

test('messages paging: limit, afterSeq and roles agree with each other', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  await prompt(b, id, 'one');
  await waitForState(b, id, ['done']);
  await b.call(`/api/sessions/${id}/seen`, post({}));
  await prompt(b, id, 'two');
  await waitForState(b, id, ['done']);

  const all = (await b.call(`/api/sessions/${id}/messages`)).body;
  assert.ok(all.length >= 4, 'two user + two assistant');
  const last = (await b.call(`/api/sessions/${id}/messages?limit=1`)).body;
  assert.deepEqual(
    last.map((m: any) => m.id),
    [all.at(-1).id],
    'limit keeps the newest',
  );
  const users = (await b.call(`/api/sessions/${id}/messages?roles=user`)).body;
  assert.ok(users.every((m: any) => m.role === 'user') && users.length === 2);
  const tail = (await b.call(`/api/sessions/${id}/messages?afterSeq=${all[1].seq}`)).body;
  assert.ok(tail.every((m: any) => m.seq > all[1].seq));
});

test('export returns JSON by default and markdown on request', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  await prompt(b, id, 'export me');
  await waitForState(b, id, ['done']);

  const json = await b.fetch(`/api/sessions/${id}/export`);
  assert.match(json.headers.get('content-type') ?? '', /application\/json/);
  assert.ok(JSON.parse(await json.text()));
  const md = await b.fetch(`/api/sessions/${id}/export?format=markdown`);
  assert.match(md.headers.get('content-type') ?? '', /markdown/);
});

test('a policy rule loaded at runtime changes the next decision', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const missing = await b.call('/api/policy/load', post({ file: '/no/such/policy.json' }));
  assert.ok(missing.status >= 400 && missing.status < 600);
  assert.ok(missing.body.error.code);

  const intent = { agent: 'demo', kind: 'permission', tool: 'Bash', command: 'ls' };
  const before = await b.call('/api/policy/explain', post(intent));
  await b.call(
    '/api/policy',
    post({ rules: [{ agent: 'demo', kind: 'permission', tool: 'Bash', action: 'allow_once' }] }),
  );
  const after = await b.call('/api/policy/explain', post(intent));
  assert.notDeepEqual(after.body, before.body, 'the added rule is in force');
});

test('two harnesses coexist, each with its own behaviour', async (t) => {
  const b = await boot({
    specs: [demoSpec({ ...quiet, id: 'good' }), demoSpec({ ...quiet, id: 'bad', fail: true })],
  });
  t.after(() => b.dispose());

  const adapters = await b.call('/api/adapters');
  const ids = adapters.body.map((a: any) => a.id);
  assert.ok(ids.includes('good') && ids.includes('bad'));

  const [good, bad] = [await newSession(b, 'good'), await newSession(b, 'bad')];
  await Promise.all([prompt(b, good), prompt(b, bad)]);
  assert.equal((await waitForState(b, good, ['done', 'errored'])).state, 'done');
  assert.equal((await waitForState(b, bad, ['done', 'errored'])).state, 'errored');
});

test('closing a running session stops its process and frees it', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  await prompt(b, id);
  await waitForState(b, id, ['working']);

  assert.equal((await b.call(`/api/sessions/${id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await b.call(`/api/sessions/${id}`)).status, 404);
  assert.equal((await prompt(b, id)).status, 404);
});

test('shutting down with live SSE clients and a running turn completes', async (_t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  const id = await newSession(b);
  const events = subscribe(b.server.url);
  await prompt(b, id);
  await waitForState(b, id, ['working']);

  const started = Date.now();
  await b.dispose();
  events.close();
  assert.ok(Date.now() - started < 8000, 'close() did not wait on open streams or the child');
});
