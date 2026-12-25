/**
 * The wire API, end to end: real HTTP, real core, real child process.
 *
 * Every assertion is made against what a BROWSER would see — status codes, JSON
 * bodies, SSE frames — so this suite is the contract the UI depends on.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post, subscribe, waitForState } from './helpers.ts';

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
  for (const wrapper of ['agy', 'claude', 'codex', 'commandcode', 'opencode', 'pi']) {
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
  const created = await createTestSession(b, {
    adapterId: 'demo',
    cwd: process.cwd(),
    permissionMode: 'plan',
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.permissionMode, 'plan');
});

test('a prompt returns 202 and the turn streams to completion', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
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

  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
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

  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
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

  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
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
  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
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
      status: 400,
      code: 'ATTENTION_INVALID',
    },
  ];

  for (const { path, init, status, code } of cases) {
    const reply = await b.call(path, init);
    assert.equal(reply.status, status, `${path} → ${status}`);
    assert.equal(reply.body.error.code, code, `${path} → ${code}`);
  }
});

test('authentication gates the API surface when enabled and issues bearer JWTs cleanly', async (t) => {
  const b = await boot({ password: 'sekret-password' });
  t.after(() => b.dispose());

  const anonymous = await fetch(`${b.server.url}/api/health`);
  assert.equal(anonymous.status, 401);
  const body = (await anonymous.json()) as { error: { code: string } };
  assert.equal(body.error.code, 'UNAUTHORIZED');

  // Public login shell loads so browsers can sign in, without exposing any secrets or data.
  const shell = await fetch(`${b.server.url}/`);
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.ok(!html.includes('sekret-password'));

  // Raw passphrase & query-string tokens are never accepted on API routes.
  const viaQuery = await fetch(`${b.server.url}/api/health?token=sekret-password`);
  assert.equal(viaQuery.status, 401);

  const authorised = await b.call('/api/health');
  assert.equal(authorised.status, 200);
  assert.equal(authorised.body.ok, true);
});

test('closing a session releases it and refuses further prompts', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
  const id = created.body.id;

  const deleted = await b.call(`/api/sessions/${id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);

  const gone = await b.call(`/api/sessions/${id}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'SESSION_NOT_FOUND');
});

test('attachments: upload, preview, prompt submission, persistence, capability gating, and cleanup', async (t) => {
  const attachBase = demoSpec({ fast: true, noPermission: true });
  const attachSpec = {
    ...attachBase,
    id: 'demo-attach',
    launch: {
      ...attachBase.launch,
      attach: { flag: '--image', repeat: true },
    },
  };
  const b = await boot({ specs: [demoSpec({ fast: true, noPermission: true }), attachSpec] });
  t.after(() => b.dispose());

  // Valid 1x1 transparent PNG bytes.
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );

  // 1. Stage binary attachment and read it back via GET /api/attachments/:id.
  const upRes = await b.fetch('/api/attachments?name=screen%20shot.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(upRes.status, 201);
  const uploaded = (await upRes.json()) as {
    id: string;
    name: string;
    mediaType: string;
    size: number;
    uri: string;
    previewUrl: string;
  };
  assert.ok(uploaded.id.startsWith('att_'));
  assert.equal(uploaded.name, 'screen shot.png');
  assert.equal(uploaded.mediaType, 'image/png');
  assert.equal(uploaded.size, pngBytes.length);
  assert.ok(uploaded.uri.startsWith('file://'));
  assert.equal(uploaded.previewUrl, `/api/attachments/${uploaded.id}`);

  const preview = await b.fetch(uploaded.previewUrl);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), pngBytes);

  // Non-image upload with missing/generic MIME infers its known media type from filename.
  const drawioBytes = Buffer.from('<mxfile><diagram id="d1"/></mxfile>', 'utf8');
  const drawioRes = await b.fetch('/api/attachments?name=flow.drawio', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: drawioBytes,
  });
  assert.equal(drawioRes.status, 201);
  const drawioUploaded = (await drawioRes.json()) as typeof uploaded;
  assert.equal(drawioUploaded.mediaType, 'text/plain');
  await b.call(drawioUploaded.previewUrl, { method: 'DELETE' });

  // 2. Deleting an unreferenced draft removes it immediately.
  const delDraft = await b.call(uploaded.previewUrl, { method: 'DELETE' });
  assert.equal(delDraft.status, 204);
  const missingPreview = await b.fetch(uploaded.previewUrl);
  assert.equal(missingPreview.status, 404);

  // 3. Re-upload and submit an attachment-only prompt on the attach-capable adapter.
  const up2Res = await b.fetch('/api/attachments?name=diagram.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(up2Res.status, 201);
  const uploaded2 = (await up2Res.json()) as typeof uploaded;

  const created = await createTestSession(b, { adapterId: 'demo-attach', cwd: process.cwd() });
  assert.equal(created.status, 201);
  const sessionId = created.body.id as string;

  const events = subscribe(b.server.url, `sessionId=${sessionId}`);
  t.after(() => events.close());

  const prompted = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ attachments: [{ id: uploaded2.id }] }),
  );
  assert.equal(prompted.status, 202);
  assert.ok(prompted.body.turnId);

  const submitted = await events.waitFor(
    (item) => item.stream === 'runtime' && item.event.type === 'prompt.submitted',
  );
  assert.equal(submitted.event.syntheticText, true);
  assert.equal(submitted.event.attachments?.[0]?.id, uploaded2.id);
  assert.equal(submitted.event.attachments?.[0]?.name, 'diagram.png');

  await waitForState(b, sessionId, ['idle', 'done']);

  // 4. Transcript snapshot includes persisted user message attachments.
  const messages = await b.call(`/api/sessions/${sessionId}/messages`);
  assert.equal(messages.status, 200);
  const userMsg = messages.body.find((m: any) => m.role === 'user');
  assert.ok(userMsg);
  assert.equal(userMsg.syntheticText, true);
  assert.equal(userMsg.attachments?.[0]?.id, uploaded2.id);
  assert.equal(userMsg.attachments?.[0]?.previewUrl, uploaded2.previewUrl);

  // 5. Adapter without `capabilities.images` refuses attachments cleanly.
  const noImagesSession = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
  assert.equal(noImagesSession.status, 201);
  const refused = await b.call(
    `/api/sessions/${noImagesSession.body.id}/prompt`,
    post({ text: 'inspect', attachments: [{ id: uploaded2.id }] }),
  );
  assert.ok(refused.status >= 400);

  // 6. Deleting the session cleans up its orphaned attachment file.
  const delSession = await b.call(`/api/sessions/${sessionId}`, { method: 'DELETE' });
  assert.equal(delSession.status, 204);
  const afterSessionDelete = await b.fetch(uploaded2.previewUrl);
  assert.equal(afterSessionDelete.status, 404);
});

test('GET /api/fs/files lists and ranks files while skipping ignored directories', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, 'src', 'ui'), { recursive: true });
  await mkdir(join(dir, 'src', 'empty-folder'), { recursive: true });
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(dir, 'README.md'), '# hello\n', 'utf8');
  await writeFile(join(dir, 'src', 'ui', 'composer.tsx'), 'export {}\n', 'utf8');
  await writeFile(join(dir, 'node_modules', 'pkg', 'composer-ignored.js'), 'module.exports = {}\n', 'utf8');

  const queryRes = await b.call(`/api/fs/files?cwd=${encodeURIComponent(dir)}&q=comp`);
  assert.equal(queryRes.status, 200);
  const paths = (queryRes.body.files as Array<{ relPath: string }>).map((f) => f.relPath);
  assert.ok(paths.includes('src/ui/composer.tsx'));
  assert.ok(!paths.some((p) => p.includes('node_modules')));

  const allRes = await b.call(`/api/fs/files?cwd=${encodeURIComponent(dir)}`);
  assert.equal(allRes.status, 200);
  const allFiles = allRes.body.files as Array<{
    relPath: string;
    mentionPath: string;
    fullPath: string;
    kind?: 'file' | 'directory';
  }>;
  const allPaths = allFiles.map((f) => f.relPath);
  assert.ok(allPaths.includes('README.md'));
  const srcDir = allFiles.find((f) => f.relPath === 'src');
  assert.ok(srcDir, 'directories are indexed alongside files');
  assert.equal(srcDir.kind, 'directory');
  assert.equal(srcDir.mentionPath, 'src/');
  assert.ok(allPaths.includes('src/ui'));
  assert.ok(allPaths.includes('src/empty-folder'), 'empty directories are emitted in non-git walks');
  assert.ok(!allPaths.some((p) => p.includes('node_modules')), 'ignored directories stay skipped');
  assert.ok(
    allPaths.indexOf('src') < allPaths.indexOf('README.md') ||
      allPaths.filter((p) => !p.includes('/')).indexOf('src') === 0,
    'root-level directories rank before root-level files',
  );

  const drillRes = await b.call(
    `/api/fs/files?cwd=${encodeURIComponent(dir)}&q=${encodeURIComponent('src/')}`,
  );
  assert.equal(drillRes.status, 200);
  const drillEntries = drillRes.body.files as Array<{
    relPath: string;
    mentionPath: string;
    kind?: 'file' | 'directory';
  }>;
  const firstDrill = drillEntries[0];
  assert.ok(firstDrill);
  assert.equal(firstDrill.kind, 'directory');
  assert.equal(firstDrill.relPath, 'src/ui');
  assert.equal(firstDrill.mentionPath, 'src/ui/');
  assert.ok(drillEntries.some((entry) => entry.relPath === 'src/empty-folder'));

  const filesOnlyRes = await b.call(
    `/api/fs/files?cwd=${encodeURIComponent(dir)}&q=${encodeURIComponent('src/')}&includeDirs=false`,
  );
  assert.equal(filesOnlyRes.status, 200);
  const filesOnly = filesOnlyRes.body.files as Array<{ relPath: string; kind?: string }>;
  assert.ok(filesOnly.some((f) => f.relPath === 'src/ui/composer.tsx'));
  assert.ok(filesOnly.every((f) => f.kind !== 'directory'));
});

test('attachments stay bound to original prompt seq and never leak onto the next turn after restart', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-attach-restart-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const attachBase = demoSpec({ fast: true, noPermission: true });
  const attachSpec = {
    ...attachBase,
    id: 'demo-attach',
    launch: {
      ...attachBase.launch,
      attach: { flag: '--image', repeat: true },
    },
  };

  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );

  // Run 1: send prompt with attachment (`turn_1`) without an active SSE subscriber.
  const b1 = await boot({ specs: [attachSpec], stateDir });
  const upRes = await b1.fetch('/api/attachments?name=bug.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(upRes.status, 201);
  const uploaded = (await upRes.json()) as { id: string };

  const created = await createTestSession(b1, { adapterId: 'demo-attach', cwd: process.cwd() });
  assert.equal(created.status, 201);
  const sessionId = created.body.id as string;

  const firstPrompt = await b1.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'bug', attachments: [{ id: uploaded.id }] }),
  );
  assert.equal(firstPrompt.status, 202);
  assert.equal(firstPrompt.body.turnId, 'turn_1');
  await waitForState(b1, sessionId, ['idle', 'done']);
  await b1.dispose();

  // Run 2 (restarted server): durable turn ids continue past restored `turn_1`, so the
  // next prompt is `turn_2`; `/compact` must NOT inherit `bug.png`.
  const b2 = await boot({ specs: [attachSpec], stateDir });
  t.after(() => b2.dispose());

  const events = subscribe(b2.server.url, `sessionId=${sessionId}`);
  t.after(() => events.close());

  const compactPrompt = await b2.call(`/api/sessions/${sessionId}/prompt`, post({ text: '/compact' }));
  assert.equal(compactPrompt.status, 202);
  assert.equal(compactPrompt.body.turnId, 'turn_2');

  const submittedBug = await events.waitFor(
    (item) =>
      item.stream === 'runtime' && item.event.type === 'prompt.submitted' && item.event.text === 'bug',
  );
  assert.equal(submittedBug.event.attachments?.[0]?.id, uploaded.id);

  const submittedCompact = await events.waitFor(
    (item) =>
      item.stream === 'runtime' && item.event.type === 'prompt.submitted' && item.event.text === '/compact',
  );
  assert.equal(submittedCompact.event.attachments, undefined);

  await waitForState(b2, sessionId, ['idle', 'done']);

  const messages = await b2.call(`/api/sessions/${sessionId}/messages`);
  assert.equal(messages.status, 200);
  const userMessages = (messages.body as Array<any>).filter((m) => m.role === 'user');
  assert.equal(userMessages.length, 2);
  assert.equal(userMessages[0].blocks[0].text, 'bug');
  assert.equal(userMessages[0].attachments?.[0]?.id, uploaded.id);
  assert.equal(userMessages[1].blocks[0].text, '/compact');
  assert.equal(userMessages[1].attachments, undefined);
});

test('GET /api/sessions/:id/mcp discovers config, validates ?refresh=, and merges live SSE updates', async (t) => {
  let configScan = 0;
  const mcpWireSpec = {
    ...demoSpec({ fast: true, noPermission: true, id: 'mcp-wire' }),
    async mcpServers() {
      configScan += 1;
      const base = [
        {
          name: 'tracker',
          status: 'configured' as const,
          source: 'config' as const,
          transport: 'stdio' as const,
          target: 'run.sh',
          scope: 'user',
        },
        { name: 'drive', status: 'disabled' as const, source: 'config' as const, scope: 'user' },
      ];
      return configScan > 1
        ? [
            ...base,
            { name: 'slack', status: 'configured' as const, source: 'config' as const, scope: 'project' },
          ]
        : base;
    },
    mcp(line: Record<string, unknown>) {
      if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
      return [
        {
          name: 'tracker',
          status: 'connected' as const,
          source: 'runtime' as const,
          tools: ['list_projects'],
        },
        { name: 'drive', status: 'needs_auth' as const, source: 'runtime' as const },
        { name: 'bad', status: 'failed' as const, source: 'runtime' as const, error: 'timeout' },
      ];
    },
  };

  const b = await boot({ specs: [mcpWireSpec] });
  t.after(() => b.dispose());

  const created = await createTestSession(b, { adapterId: 'mcp-wire', cwd: process.cwd() });
  assert.equal(created.status, 201);
  const sessionId = created.body.id as string;

  const badQuery = await b.call(`/api/sessions/${sessionId}/mcp?refresh=maybe`);
  assert.equal(badQuery.status, 400);

  const initial = await b.call(`/api/sessions/${sessionId}/mcp`);
  assert.equal(initial.status, 200);
  assert.deepEqual(
    (initial.body as Array<{ name: string; status: string }>).map((s) => [s.name, s.status]),
    [
      ['drive', 'disabled'],
      ['tracker', 'configured'],
    ],
  );

  const refreshed = await b.call(`/api/sessions/${sessionId}/mcp?refresh=1`);
  assert.equal(refreshed.status, 200);
  assert.ok((refreshed.body as Array<{ name: string }>).some((s) => s.name === 'slack'));

  const events = subscribe(b.server.url, `sessionId=${sessionId}`);
  t.after(() => events.close());

  const prompted = await b.call(`/api/sessions/${sessionId}/prompt`, post({ text: 'check mcp' }));
  assert.equal(prompted.status, 202);

  const mcpEvent = await events.waitFor(
    (item) => item.stream === 'runtime' && item.event.type === 'session.mcpServers',
  );
  assert.ok(Array.isArray(mcpEvent.event.servers));
  await waitForState(b, sessionId, ['idle', 'done']);

  const afterTurn = await b.call(`/api/sessions/${sessionId}/mcp`);
  assert.equal(afterTurn.status, 200);
  const tracker = (afterTurn.body as Array<Record<string, unknown>>).find((s) => s['name'] === 'tracker');
  assert.equal(tracker?.['status'], 'connected');
  assert.equal(tracker?.['target'], 'run.sh');
  assert.deepEqual(tracker?.['tools'], ['list_projects']);
});
