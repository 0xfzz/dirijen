/**
 * Smoke test run on every CI platform: the built UI is served and one turn goes
 * through a real server to a harness process and back. Needs `bun run build`.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, createTestSession, post, waitForState } from './helpers.ts';

test('the built UI is served and a harness turn completes', async (t) => {
  const b = await boot({ wrappers: { adapters: [], adapterSpecs: [] } });
  t.after(() => b.dispose());

  const page = await b.fetch('/');
  assert.equal(page.status, 200);
  const script = /<script type="module" src="([^"]+)"/.exec(await page.text())?.[1];
  assert.ok(script, 'the page names its app bundle');
  const bundle = await b.fetch(script);
  assert.equal(bundle.status, 200);
  await bundle.arrayBuffer();

  const created = await createTestSession(b);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  const accepted = await b.call(`/api/sessions/${id}/prompt`, post({ text: 'go' }));
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  // `done` is the web view of an idle session with an unread turn.
  await waitForState(b, id, ['idle', 'done']);

  const thread = await b.call(`/api/sessions/${id}/messages`);
  assert.equal(thread.status, 200);
  assert.ok(
    thread.body.some((message: { role: string }) => message.role === 'assistant'),
    'the harness replied',
  );
});
