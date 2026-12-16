/**
 * `GET /api/bootstrap` — the single-request boot snapshot must return the
 * info, sessions, workspaces, and panes payloads exactly as the individual
 * unfiltered endpoints return them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, post } from './helpers.ts';

test('GET /api/bootstrap returns one payload matching the individual endpoints', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const created = await b.call('/api/workspaces', post({ name: 'Bootstrap' }));
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const bootRes = await b.call('/api/bootstrap');
  assert.equal(bootRes.status, 200, JSON.stringify(bootRes.body));
  assert.equal(bootRes.body.info.name, '@dirijen/web');
  assert.ok(Array.isArray(bootRes.body.info.adapters));
  assert.ok(Array.isArray(bootRes.body.sessions));
  assert.ok(Array.isArray(bootRes.body.workspaces));
  assert.ok(Array.isArray(bootRes.body.panes));
  assert.ok(
    (bootRes.body.workspaces as Array<{ id: string }>).some((workspace) => workspace.id === created.body.id),
    'bootstrap workspaces contains the created workspace',
  );

  const info = await b.call('/api/info');
  assert.equal(info.status, 200);
  assert.deepEqual(bootRes.body.info, info.body);

  const sessions = await b.call('/api/sessions');
  assert.equal(sessions.status, 200);
  assert.deepEqual(bootRes.body.sessions, sessions.body);

  const workspaces = await b.call('/api/workspaces');
  assert.equal(workspaces.status, 200);
  assert.deepEqual(bootRes.body.workspaces, workspaces.body);

  const panes = await b.call('/api/panes');
  assert.equal(panes.status, 200);
  assert.deepEqual(bootRes.body.panes, panes.body);
});
