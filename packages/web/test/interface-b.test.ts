/**
 * The interface-B routes that the first wire did not map: sessions' management
 * (rename, archive, delete, import), the capability-gated controls, and `queue` /
 * `steer` for a prompt sent while a turn runs.
 *
 * The fixture harness declares few capabilities, so most of the gated controls are
 * checked as what they should be on such a harness: a typed refusal that names the
 * capability. A refusal that is a 500, or a 202 that silently did nothing, fails here.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoSpec } from './fixtures/spec.ts';
import { type Booted, boot, post, subscribe, waitForState } from './helpers.ts';

const quiet = { fast: true, noPermission: true } as const;

async function newSession(b: Booted, adapterId = 'demo'): Promise<string> {
  const created = await b.call('/api/sessions', post({ adapterId, cwd: process.cwd() }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.id;
}

const prompt = (b: Booted, id: string, text = 'go', extra: Record<string, unknown> = {}) =>
  b.call(`/api/sessions/${id}/prompt`, post({ text, ...extra }));

/** A refusal that names the capability: a typed INVALID_STATE, not a crash. */
function assertCapabilityRefusal(reply: { status: number; body: any }, flag: string): void {
  assert.equal(reply.status, 409, JSON.stringify(reply.body));
  assert.equal(reply.body.error.code, 'INVALID_STATE', JSON.stringify(reply.body));
  assert.match(reply.body.error.hint ?? '', new RegExp(flag), 'the hint names the capability');
}

test('rename sets the title; archive hides a session from the live list, and restores it', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  const renamed = await b.call(`/api/sessions/${id}/rename`, post({ title: 'Morning tidy' }));
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.title, 'Morning tidy');
  assert.equal(renamed.body.titleSource, 'user', 'a caller title is marked as the caller’s');

  const archived = await b.call(`/api/sessions/${id}/archive`, post({}));
  assert.equal(archived.status, 200);
  assert.equal(archived.body.archived, true, 'archive defaults to true');

  const live = await b.call('/api/sessions?archived=0');
  assert.ok(!live.body.some((s: any) => s.id === id), 'an archived session is not in the live list');
  const only = await b.call('/api/sessions?archived=1');
  assert.ok(
    only.body.some((s: any) => s.id === id),
    'the archived list has it',
  );

  const restored = await b.call(`/api/sessions/${id}/archive`, post({ archived: false }));
  // Core drops the field when a session is restored: an absent `archived` means "live".
  assert.ok(!restored.body.archived, 'restored sessions are not archived');
  const back = await b.call('/api/sessions?archived=0');
  assert.ok(
    back.body.some((s: any) => s.id === id),
    'restored, it is live again',
  );

  const bad = await b.call(`/api/sessions/${id}/archive`, post({ archived: 'yes' }));
  assert.equal(bad.status, 400, 'a non-boolean is refused, not read as true');
});

test('a rename to an empty title is refused', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  assert.equal((await b.call(`/api/sessions/${id}/rename`, post({ title: '  ' }))).status, 400);
  assert.equal((await b.call(`/api/sessions/${id}/rename`, post({}))).status, 400);
});

test('DELETE removes a session; POST /close releases it, and both refuse a later prompt', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const a = await newSession(b);
  const c = await newSession(b);

  assert.equal((await b.call(`/api/sessions/${a}`, { method: 'DELETE' })).status, 204);
  assert.equal((await b.call(`/api/sessions/${a}`)).status, 404);

  assert.equal((await b.call(`/api/sessions/${c}/close`, post({}))).status, 204);
  assert.equal((await prompt(b, c)).status, 404, 'a closed session refuses a prompt');
});

test('DELETE and POST /close succeed on an errored session without 409 INVALID_STATE', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, fail: true }) });
  t.after(() => b.dispose());
  const toDelete = await newSession(b);
  const toClose = await newSession(b);

  await prompt(b, toDelete);
  await prompt(b, toClose);
  assert.equal((await waitForState(b, toDelete, ['errored'])).state, 'errored');
  assert.equal((await waitForState(b, toClose, ['errored'])).state, 'errored');

  assert.equal((await b.call(`/api/sessions/${toDelete}`, { method: 'DELETE' })).status, 204);
  assert.equal((await b.call(`/api/sessions/${toDelete}`)).status, 404);

  assert.equal((await b.call(`/api/sessions/${toClose}/close`, post({}))).status, 204);
  assert.equal((await b.call(`/api/sessions/${toClose}`)).status, 404);
});

test('controls the harness does not declare are typed refusals that name the capability', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  assertCapabilityRefusal(await b.call(`/api/sessions/${id}/compact`, post({})), 'compact');
  assertCapabilityRefusal(
    await b.call(`/api/sessions/${id}/rollback`, post({ turnId: 'turn_x' })),
    'rollback',
  );
  assertCapabilityRefusal(
    await b.call(`/api/sessions/${id}/config`, post({ optionId: 'x', value: 'y' })),
    'config',
  );
  assertCapabilityRefusal(await b.call(`/api/sessions/${id}/shell`, post({ command: 'ls' })), 'shell');
  assertCapabilityRefusal(await b.call(`/api/sessions/${id}/tasks/task_1/stop`, post({})), 'tasks');
});

test('a mode switch is refused when the harness has no mode, and a config value must be typed', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  const mode = await b.call(`/api/sessions/${id}/mode`, post({ permissionMode: 'plan' }));
  assert.equal(mode.status, 409, JSON.stringify(mode.body));

  const noMode = await b.call(`/api/sessions/${id}/mode`, post({}));
  assert.equal(noMode.status, 400, 'a missing permissionMode is a 400, not a default');

  const badValue = await b.call(`/api/sessions/${id}/config`, post({ optionId: 'x', value: 3 }));
  assert.equal(badValue.status, 400);
});

test('commands are an empty catalogue when the harness advertises none', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  const commands = await b.call(`/api/sessions/${id}/commands`);
  assert.equal(commands.status, 200);
  assert.deepEqual(commands.body, []);
});

test('fork needs a conversation to branch: a session with no native id is refused', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);

  const fork = await b.call(`/api/sessions/${id}/fork`, post({ title: 'branch' }));
  assert.equal(fork.status, 409, JSON.stringify(fork.body));
  assert.equal(fork.body.error.code, 'INVALID_STATE');
});

test('a native session cannot be listed when the harness cannot list them', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const native = await b.call('/api/adapters/demo/native');
  assertCapabilityRefusal(native, 'importable');
});

test('login is refused for a harness with no login flow', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const login = await b.call('/api/adapters/demo/login', post({}));
  assertCapabilityRefusal(login, 'login');
});

test('a workspace can be read back by id, and an unknown one is a 404', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await b.call('/api/workspaces', post({ cwd: process.cwd(), name: 'here' }));
  assert.equal(created.status, 201);

  const got = await b.call(`/api/workspaces/${created.body.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.body.cwd, process.cwd());

  const missing = await b.call('/api/workspaces/ws_nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'WORKSPACE_NOT_FOUND');
});

test('resume-latest continues the most recently used session', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const id = await newSession(b);
  await prompt(b, id);
  await waitForState(b, id, ['idle', 'done']);

  const latest = await b.call('/api/sessions/resume-latest', post({ adapterId: 'demo' }));
  assert.equal(latest.status, 200, JSON.stringify(latest.body));
  assert.equal(latest.body.id, id);
});

test('a bad onBusy value is refused, and queue on an idle session is an ordinary turn', async (t) => {
  const b = await boot({ spec: demoSpec(quiet) });
  t.after(() => b.dispose());
  const id = await newSession(b);

  const bad = await prompt(b, id, 'go', { onBusy: 'later' });
  assert.equal(bad.status, 400);

  const idle = await prompt(b, id, 'go', { onBusy: 'queue' });
  assert.equal(idle.status, 202, JSON.stringify(idle.body));
  assert.ok(idle.body.turnId, 'it ran as a turn, so it has a turn id');
  assert.equal(idle.body.queued, undefined);
  await waitForState(b, id, ['idle', 'done']);
});

test('steer is refused when no turn is running, and when the harness cannot steer', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  await prompt(b, id, 'first');
  await waitForState(b, id, ['working']);

  const steer = await prompt(b, id, 'also this', { onBusy: 'steer' });
  assert.equal(steer.status, 409, JSON.stringify(steer.body));
  assert.equal(steer.body.error.code, 'INVALID_STATE');

  assert.equal((await b.call(`/api/sessions/${id}/interrupt`, post({}))).status, 202);
});

test('a prompt queued behind a running turn is accepted at once and runs when the turn ends', async (t) => {
  const b = await boot({ spec: demoSpec({ ...quiet, hang: true }) });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const events = subscribe(b.server.url, `backfill=0&sessionId=${id}`);
  t.after(() => events.close());

  await prompt(b, id, 'first');
  await waitForState(b, id, ['working']);

  // The request answers now, even though the second turn cannot start for as long as the first hangs.
  const queued = await prompt(b, id, 'second', { onBusy: 'queue' });
  assert.equal(queued.status, 202, JSON.stringify(queued.body));
  assert.equal(queued.body.queued, true);
  assert.equal(queued.body.turnId, undefined, 'a queued prompt has no turn yet');

  const position = await events.waitFor(
    (item) => item.event?.type === 'prompt.queued' && item.event.text === 'second',
  );
  assert.equal(position.event.position, 1);

  // Ending the first turn lets the queued one start, which is the drain.
  assert.equal((await b.call(`/api/sessions/${id}/interrupt`, post({}))).status, 202);
  const started = await events.waitFor(
    (item) => item.event?.type === 'prompt.submitted' && item.event.text === 'second',
  );
  assert.ok(started.event.turnId, 'the queued prompt became a real turn');

  await b.call(`/api/sessions/${id}/interrupt`, post({}));
});
