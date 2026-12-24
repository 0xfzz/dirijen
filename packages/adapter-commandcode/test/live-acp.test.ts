/** Live Command Code smoke test; opt-in with DIRIJEN_LIVE_COMMANDCODE=1. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAdapter } from '../src/index.ts';

const live = process.env['DIRIJEN_LIVE_COMMANDCODE'] === '1';

test('live: Command Code binary is installed and its ACP session opens', { skip: !live }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-live-'));
  try {
    const adapter = createAdapter();
    const probe = await adapter.probe();
    assert.equal(probe.installed, true);
    if (!probe.installed) return;
    assert.notEqual(probe.version, 'unknown');
    assert.equal(probe.auth.state, 'authenticated');
    const models = await adapter.models?.();
    assert.ok(models !== undefined && models.length > 0, 'the live --list-models catalogue parses');
    assert.ok(
      models.some((model) => model.default === true),
      'a default model is marked',
    );
    const session = await adapter.openSession!({
      sessionId: 'live-cc',
      cwd,
      permissionMode: 'accept-edits',
    });
    const bootstrap = await session.bootstrap?.();
    assert.ok(Array.isArray(bootstrap));
    await session.close();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
