/**
 * The web host's two promises to someone who stepped away: an ask waits for
 * them unless the host bounds it, and a queued prompt that could not run is
 * shown in the thread instead of vanishing.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoSpec } from './fixtures/spec.ts';
import { type Booted, boot, createTestSession, post, subscribe, waitForState } from './helpers.ts';

async function newSession(b: Booted): Promise<string> {
  const created = await createTestSession(b, { adapterId: 'demo', cwd: process.cwd() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.id;
}

const prompt = (b: Booted, id: string, text: string, extra: Record<string, unknown> = {}) =>
  b.call(`/api/sessions/${id}/prompt`, post({ text, ...extra }));

async function pendingAsk(b: Booted, id: string) {
  const events = subscribe(b.server.url);
  try {
    await prompt(b, id, 'go');
    await events.waitFor((item) => item.event?.type === 'permission.request');
    const pending = await b.call(`/api/attention?sessionId=${id}&pending=true`);
    return pending.body[0];
  } finally {
    events.close();
  }
}

test('without a bound, an ask has no deadline and stays pending', async (t) => {
  const b = await boot({ spec: demoSpec({ fast: true }), turnTimeoutMs: 0 });
  t.after(() => b.dispose());
  assert.equal((await b.call('/api/info')).body.attentionTimeoutMs, 0);
  const id = await newSession(b);
  const ask = await pendingAsk(b, id);
  assert.equal(ask.expiresAt, undefined);
  assert.equal((await b.call(`/api/sessions/${id}`)).body.state, 'blocked');
  await b.call(`/api/sessions/${id}/interrupt`, post({}));
  await waitForState(b, id, ['cancelled', 'done']);
});

test('a bounded ask carries the deadline its card counts down to', async (t) => {
  const b = await boot({ spec: demoSpec({ fast: true }), turnTimeoutMs: 60_000 });
  t.after(() => b.dispose());
  const id = await newSession(b);
  const ask = await pendingAsk(b, id);
  assert.equal(ask.expiresAt, ask.createdAt + 60_000);
  await b.call(`/api/sessions/${id}/interrupt`, post({}));
});

test('a queued prompt that never ran is shown in the thread after a restart', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-queue-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const spec = demoSpec({ fast: true, noPermission: true, hang: true });

  const first = await boot({ spec, stateDir });
  const id = await newSession(first);
  await prompt(first, id, 'running');
  await waitForState(first, id, ['working']);
  const queued = await prompt(first, id, 'queued behind it', { onBusy: 'queue' });
  assert.equal(queued.body.queued, true);
  await first.dispose();

  const second = await boot({ spec, stateDir });
  t.after(() => second.dispose());
  const messages = (await second.call(`/api/sessions/${id}/messages`)).body;
  const notices = messages
    .filter((message: { role: string }) => message.role === 'system')
    .flatMap((message: { blocks: Array<{ message: string }> }) =>
      message.blocks.map((block) => block.message),
    );
  assert.deepEqual(notices, ['Queued prompt was not run (runtime closing):\nqueued behind it']);
});
