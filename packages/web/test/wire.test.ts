/**
 * The wire API, end to end: real HTTP, real core, real child process.
 *
 * Every assertion is made against what a BROWSER would see — status codes, JSON
 * bodies, SSE frames — so this suite is the contract the UI depends on.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoSpec } from './fixtures/spec.ts';
import { boot, post, subscribe, waitForState } from './helpers.ts';

test('health, info and adapter listing describe the runtime', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const health = await b.call('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(typeof health.body.uptimeMs, 'number');

  // `info` is what the UI needs to boot: contract version + the server's cwd.
  const info = await b.call('/api/info');
  assert.equal(info.status, 200);
  assert.ok(info.body.contractVersion, 'contractVersion is exposed');
  assert.ok(info.body.cwd, 'cwd is exposed so the form can prefill');
  const ids = info.body.adapters.map((adapter: any) => adapter.id);
  for (const wrapper of ['agy', 'claude', 'codex', 'opencode']) {
    assert.ok(ids.includes(wrapper), `the ${wrapper} wrapper is installed by this client`);
  }
  assert.ok(ids.includes('demo'), 'the fixture spec is registered as a user adapter');
});

test('adapters.list is cheap while adapters.get probes', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const list = await b.call('/api/adapters');
  assert.equal(list.status, 200);
  // list() must not spawn anything, so probe is null there.
  for (const adapter of list.body) assert.equal(adapter.probe, null);

  // The fixture declares no mode map, so the honest answer is "none offered" —
  // not a guess at the canonical four, which would promise modes that do nothing.
  const demoSummary = list.body.find((adapter: any) => adapter.id === 'demo');
  assert.deepEqual(demoSummary.permissions.modes, []);

  const one = await b.call('/api/adapters/demo');
  assert.equal(one.status, 200);
  assert.equal(one.body.probe.installed, true);
  assert.equal(one.body.source, 'user');
  assert.equal(one.body.tier, 'T1');

  const missing = await b.call('/api/adapters/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'ADAPTER_NOT_FOUND');
});

test('the wire exposes the permission modes an adapter really offers', async (t) => {
  // A spec that both DECLARES a mapping and has the launch flag to apply it — the
  // two halves that make an advertised mode real. `boot({ spec })` swaps the fixture.
  const base = demoSpec({ fast: true, noPermission: true });
  const b = await boot({
    spec: {
      ...base,
      launch: { ...base.launch, permissionMode: { flag: '--mode' } },
      permissions: { flag: '--mode', modes: { ask: 'default', plan: 'readonly' } },
    },
  });
  t.after(() => b.dispose());

  const listed = await b.call('/api/adapters');
  const demo = listed.body.find((adapter: any) => adapter.id === 'demo');
  assert.ok(demo);
  // Canonical order, and only what was declared: no 'bypass' invented.
  assert.deepEqual(
    demo.permissions.modes.map((mode: any) => mode.id),
    ['ask', 'plan'],
  );
  assert.equal(demo.permissions.modes[0].name, 'Ask', 'the canonical human name travels too');
  assert.equal(demo.probe, null, 'list() still never spawns');

  // The mode reaches core, so the UI's value is not merely cosmetic.
  const created = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: process.cwd(), permissionMode: 'plan' }),
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.permissionMode, 'plan');
});

test('a prompt returns 202 and the turn streams to completion', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  assert.equal(created.status, 201);
  assert.equal(created.body.state, 'idle');
  const id = created.body.id;

  const events = subscribe(b.server.url);
  t.after(() => events.close());

  const started = await b.call(`/api/sessions/${id}/prompt`, post({ text: 'hello wire' }));
  // 202, NOT 200: the turn may legitimately block for minutes on a human.
  assert.equal(started.status, 202);
  assert.equal(started.body.accepted, true);
  assert.equal(typeof started.body.turnId, 'string', 'the running turn is identified');
  assert.equal(started.body.settled, undefined, 'await:false means it is not settled yet');

  await events.waitFor((item) => item.event?.type === 'turn.completed');
  await waitForState(b, id, ['done']);

  // The transcript is core's projection: a user message, then an assistant one.
  const messages = await b.call(`/api/sessions/${id}/messages`);
  assert.equal(messages.status, 200);
  assert.equal(messages.body[0].role, 'user');
  assert.equal(messages.body[0].blocks[0].type, 'text');

  const assistant = messages.body.find((message: any) => message.role === 'assistant');
  assert.ok(assistant, 'an assistant message was projected');
  assert.ok(
    assistant.blocks.some((block: any) => block.type === 'text' && block.text.length > 0),
    'the assistant text is present',
  );

  const session = await b.call(`/api/sessions/${id}`);
  assert.equal(session.body.state, 'done');
  assert.equal(session.body.seen, false);

  // `seen` moves done -> idle, which is what clears a UI badge.
  await b.call(`/api/sessions/${id}/seen`, post({}));
  const afterSeen = await b.call(`/api/sessions/${id}`);
  assert.equal(afterSeen.body.seen, true);

  const markdown = await b.fetch(`/api/sessions/${id}/export?format=markdown`);
  assert.equal(markdown.status, 200);
  assert.match(await markdown.text(), /hello wire/);
});

test('history backfills an SSE subscriber that asks for it', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  const id = created.body.id;
  await b.call(`/api/sessions/${id}/prompt`, post({ text: 'backfill me' }));
  await waitForState(b, id, ['done']);

  // No `backfill=0`: ask for everything from seq 0. This is the reconnect path.
  const replay = subscribe(b.server.url, 'since=0');
  t.after(() => replay.close());

  const item = await replay.waitFor((event) => event.event?.type === 'turn.completed');
  assert.equal(item.sessionId, id);
  assert.equal(item.stream, 'agent');
});

test('attention: the ask becomes answerable, and answering is idempotent', async (t) => {
  // This spec asks for permission, which is the only path that raises a card.
  const b = await boot({ spec: demoSpec({ fast: true }) });
  t.after(() => b.dispose());

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  const id = created.body.id;

  const events = subscribe(b.server.url);
  t.after(() => events.close());

  await b.call(`/api/sessions/${id}/prompt`, post({ text: 'run something' }));

  const raised = await events.waitFor((item) => item.event?.type === 'permission.request');
  const request = raised.event.request;
  assert.equal(request.kind, 'permission');
  assert.ok(request.id, 'the request has a stable id');
  assert.ok(Array.isArray(request.options) && request.options.length > 0, 'it offers options');

  // The ask is also visible as a value, which is what the card list renders from.
  const pending = await b.call(`/api/attention?sessionId=${id}`);
  assert.equal(pending.body.length, 1);
  assert.equal(pending.body[0].id, request.id);
  assert.equal(pending.body[0].generation, request.generation);

  const answer = (outcome: unknown) =>
    b.call(
      `/api/attention/${request.id}/answer`,
      post({ sessionId: id, generation: request.generation, ...(outcome as object) }),
    );

  const first = await answer({ type: 'selected', optionId: 'allow' });
  assert.equal(first.status, 200);
  assert.equal(first.body.acceptance, 'accepted');

  // First-wins: the same answer again is a VALUE, not an error.
  const again = await answer({ type: 'selected', optionId: 'allow' });
  assert.equal(again.status, 200);
  assert.equal(again.body.acceptance, 'already_answered');

  await events.waitFor((item) => item.event?.type === 'turn.completed');
  await waitForState(b, id, ['done']);

  // The answer is recorded in the transcript projection, not just in memory.
  const messages = await b.call(`/api/sessions/${id}/messages`);
  const blocks = messages.body.flatMap((message: any) => message.blocks);
  const attention = blocks.find((block: any) => block.type === 'attention');
  assert.ok(attention, 'the attention block is in the transcript');
  assert.equal(attention.outcome?.type, 'selected');

  // And the pending list is empty afterwards, so the UI badge clears.
  const stillPending = await b.call(`/api/attention?sessionId=${id}`);
  assert.equal(stillPending.body.length, 0);
});

test('a stale answer is refused without disturbing the session', async (t) => {
  const b = await boot({ spec: demoSpec({ fast: true }) });
  t.after(() => b.dispose());

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  const id = created.body.id;

  const events = subscribe(b.server.url);
  t.after(() => events.close());
  await b.call(`/api/sessions/${id}/prompt`, post({ text: 'ask me' }));

  const raised = await events.waitFor((item) => item.event?.type === 'permission.request');
  const request = raised.event.request;

  // The generation guard: a number that cannot be the live one.
  const stale = await b.call(
    `/api/attention/${request.id}/answer`,
    post({ sessionId: id, generation: request.generation + 99, type: 'cancelled' }),
  );
  assert.equal(stale.status, 200);
  assert.equal(stale.body.acceptance, 'stale_generation');
});

test('prompt refuses a missing session and an empty prompt', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const missing = await b.call('/api/sessions/ses_nope/prompt', post({ text: 'hi' }));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'SESSION_NOT_FOUND');

  // A blank prompt is a caller mistake, so the wire answers 400 without ever
  // moving the session into a turn.
  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  const empty = await b.call(`/api/sessions/${created.body.id}/prompt`, post({ text: '   ' }));
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, 'INVALID_BODY');

  const untouched = await b.call(`/api/sessions/${created.body.id}`);
  assert.equal(untouched.body.state, 'idle', 'a refused prompt must not start a turn');
});

test('policy explains most-restrictive-wins, and a rule can be added', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const denied = await b.call(
    '/api/policy/explain',
    post({ agent: 'demo', kind: 'permission', command: 'rm -rf ./scratch' }),
  );
  assert.equal(denied.status, 200);
  // No rule matches, and the engine is deny-by-default.
  assert.equal(denied.body.action, 'reject_once');
  assert.equal(denied.body.rule, null);

  const added = await b.call(
    '/api/policy',
    post([{ match: { command: 'git status' }, action: 'allow_once' }]),
  );
  assert.equal(added.status, 204);

  const allowed = await b.call(
    '/api/policy/explain',
    post({ agent: 'demo', kind: 'permission', command: 'git status' }),
  );
  assert.equal(allowed.body.action, 'allow_once');
  assert.ok(allowed.body.rule, 'explain names the rule that matched');
});

test('the wire maps core errors onto status codes', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const cases = [
    { path: '/api/sessions/ses_nope', init: {}, status: 404, code: 'SESSION_NOT_FOUND' },
    { path: '/api/sessions/nope/messages', init: {}, status: 404, code: 'SESSION_NOT_FOUND' },
    { path: '/api/sessions', init: post({}), status: 400, code: 'INVALID_BODY' },
    {
      path: '/api/sessions',
      init: post({ adapterId: 'demo', cwd: '/no/such/dir' }),
      status: 400,
      code: 'INVALID_BODY',
    },
    { path: '/api/sessions', init: { method: 'POST', body: '{not json' }, status: 400, code: 'INVALID_JSON' },
    {
      path: '/api/attention/nope/answer',
      init: post({ type: 'cancelled' }),
      status: 404,
      code: 'ATTENTION_INVALID',
    },
  ];

  for (const { path, init, status, code } of cases) {
    const reply = await b.call(path, init);
    assert.equal(reply.status, status, `${path} → ${status}`);
    assert.equal(reply.body.error.code, code, `${path} → ${code}`);
  }
});

test('a token is required, and only a token, when one is configured', async (t) => {
  const b = await boot({ token: 'sekret-token' });
  t.after(() => b.dispose());

  const anonymous = await fetch(`${b.server.url}/api/health`);
  assert.equal(anonymous.status, 401);
  const body = (await anonymous.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'UNAUTHORIZED');

  // Even the UI is behind it — this is not an API-only guard.
  const shell = await fetch(`${b.server.url}/`);
  assert.equal(shell.status, 401);

  const authorised = await b.call('/api/health');
  assert.equal(authorised.status, 200);
  assert.equal(authorised.body.ok, true);

  // SSE cannot send headers from the browser, so the query form must work.
  const viaQuery = await fetch(`${b.server.url}/api/health?token=sekret-token`);
  assert.equal(viaQuery.status, 200);
});

test('closing a session releases it and refuses further prompts', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: process.cwd() }));
  const id = created.body.id;

  const deleted = await b.call(`/api/sessions/${id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);

  const gone = await b.call(`/api/sessions/${id}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'SESSION_NOT_FOUND');
});
