/**
 * LIVE: one `claude -p` process across turns, against the real CLI.
 *
 * Skipped unless `DIRIJEN_LIVE_CLAUDE=1`, because it makes real (small) API calls.
 * It is the evidence the protocol's session claims rest on, on the real wire:
 *   - the second turn remembers the first, in the same conversation;
 *   - a live model change is acknowledged by the CLI (`control_response`);
 *   - an interrupt stops a running turn, and the conversation keeps going after it.
 *
 * Process identity (one process, not one per turn) is asserted against a stand-in in
 * core's `session-exec.test.ts` by pid. The CLI itself repeats `system/init` on every
 * turn, so an init count cannot show it.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '../src/index.ts';

const LIVE = process.env['DIRIJEN_LIVE_CLAUDE'] === '1';

test('live — one claude process serves several turns, remembers them, and takes live control', {
  skip: !LIVE,
  timeout: 300_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-live-claude-'));
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [createClaudeAdapter()] });
  try {
    const session = await d.sessions.create({ adapterId: 'claude', cwd: dir, onNoAnswer: 'deny' });

    const first = await d.sessions.prompt(
      session.id,
      'Remember this word for later: banana. Reply with just OK.',
    );
    assert.equal(first.stopReason, 'end_turn', `first turn: ${first.text}`);

    const second = await d.sessions.prompt(
      session.id,
      'What word did I ask you to remember? Reply with just the word.',
    );
    assert.match(second.text, /banana/i, 'the second turn remembers the first');

    const nativeId = (await d.sessions.get(session.id)).nativeId;
    assert.ok(nativeId, 'the CLI reported its session id');

    // Live control: the CLI answers set_model, so the change is accepted.
    await d.sessions.setModel(session.id, 'claude-opus-5-5');

    // Interrupt: a long turn stops, and the process still serves the next one.
    const long = d.sessions.prompt(session.id, 'Count from 1 to 300, one number per line.');
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const asked = Date.now();
    await d.sessions.interrupt(session.id);
    const cut = await long;
    assert.equal(cut.stopReason, 'cancelled', `interrupted turn: ${cut.stopReason}`);
    // Well inside core's 5 s grace period: the CLI unwound on the interrupt frame itself,
    // rather than being closed for not answering.
    assert.ok(Date.now() - asked < 4000, `the CLI unwound on its own, in ${Date.now() - asked} ms`);

    const after = await d.sessions.prompt(session.id, 'Reply with just the word PONG.');
    assert.match(after.text, /PONG/);
    assert.equal(
      (await d.sessions.get(session.id)).nativeId,
      nativeId,
      'the interrupt kept the conversation',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
