/**
 * Live checks against the installed `pi` CLI.
 *
 * Free checks (probe, models, native session listing) run whenever `pi` is on PATH.
 * Paid LLM turns are gated behind `DIRIJEN_LIVE_PI=1`.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/core';
import { createPiAdapter } from '../src/index.ts';

const LIVE = process.env.DIRIJEN_LIVE_PI === '1';

test('live (free) — probe, models, and native session listing', { timeout: 60_000 }, async (t) => {
  const adapter = createPiAdapter();
  const probe = await adapter.probe();
  if (!probe.installed) {
    t.skip('pi is not installed on PATH');
    return;
  }
  assert.notEqual(probe.version, 'unknown', 'pi version should parse');

  const models = await adapter.models?.();
  assert.ok(Array.isArray(models) && models.length > 0, 'pi lists configured models');

  const sessions = await adapter.listNativeSessions?.({ cwd: process.cwd() });
  assert.ok(Array.isArray(sessions), 'native sessions list returns an array');
});

test('live — multi-turn session against real pi CLI', { skip: !LIVE, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-live-pi-'));
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [createPiAdapter()] });
  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    const t1 = await d.sessions.prompt(session.id, 'Remember the code word: cobalt. Reply with OK.');
    assert.equal(t1.stopReason, 'end_turn');
    const t2 = await d.sessions.prompt(
      session.id,
      'What code word did I ask you to remember? Reply with just the word.',
    );
    assert.match(t2.text, /cobalt/i);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
