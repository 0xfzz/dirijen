/**
 * A spawned participant is handed the short participant skill, not the whole
 * coordinator guide; a chat's own coordinator still gets the full one.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionSurface } from '../src/mcp-bridge/surface.ts';
import { withWorld } from './world.ts';

test('I-01 a participant is forced the short skill, a coordinator the full one', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const child = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
    const surface = createSessionSurface({
      service: w.service,
      stateDir: w.dir,
      mcpCommand: '/opt/synthetic/dirijen',
    });
    const forced = async (sessionId: string) =>
      surface.skillPreload(await w.dirijen.sessions.get(sessionId)).forceSkills;

    assert.deepEqual(await forced(child.sessionId as string), ['dirijen-participant']);
    assert.deepEqual(await forced(session.id), ['dirijen-agent']);
    w.release();
  });
});
