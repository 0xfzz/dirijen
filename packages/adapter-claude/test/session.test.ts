/**
 * Claude's long-lived session, offline: the frames, how the CLI's answers are
 * recognised, its own session store, and an approval that carries an edited input.
 * The live run against the real CLI is in `live-session.test.ts`.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { claudeReply, claudeResponse } from '../src/claude-control.ts';
import { encodeProjectDir, listClaudeSessions } from '../src/claude-sessions.ts';

test("frames — the session declares the CLI's own control subtypes", () => {
  const session = claudeSpec.session;
  assert.ok(session);
  assert.deepEqual(session.interruptFrame?.('r1'), {
    type: 'control_request',
    request_id: 'r1',
    request: { subtype: 'interrupt' },
  });
  assert.deepEqual(session.setModelFrame?.('r2', 'claude-opus-5-5'), {
    type: 'control_request',
    request_id: 'r2',
    request: { subtype: 'set_model', model: 'claude-opus-5-5' },
  });
  assert.deepEqual(session.setModeFrame?.('r3', 'plan'), {
    type: 'control_request',
    request_id: 'r3',
    request: { subtype: 'set_permission_mode', mode: 'plan' },
  });
  assert.deepEqual(session.turnFrame('hi'), {
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
  });
});

test('responses — the answer to OUR request is recognised by its id, and nothing else', () => {
  const ok = { type: 'control_response', response: { subtype: 'success', request_id: 'r2' } };
  const refused = { type: 'control_response', response: { subtype: 'error', request_id: 'r2', error: 'no' } };
  assert.equal(claudeResponse(ok, 'r2'), true);
  assert.equal(claudeResponse(refused, 'r2'), false);
  assert.equal(claudeResponse(ok, 'r9'), null, 'another request is not this answer');
  assert.equal(claudeResponse({ type: 'assistant' }, 'r2'), null);
});

test('approvals — an approval with an edited input sends that input back, not the original', () => {
  const draft = {
    kind: 'permission' as const,
    behaviour: 'blocking' as const,
    title: 'Allow Bash?',
    canDefer: false,
    native: { requestId: 'c1', input: { command: 'rm -rf /tmp/scratch' } },
  };
  const edited = claudeReply(draft, { type: 'approved', input: { command: 'rm -rf /tmp/scratch/x' } }) as {
    response: { response: { behavior: string; updatedInput: unknown } };
  };
  assert.equal(edited.response.response.behavior, 'allow');
  assert.deepEqual(edited.response.response.updatedInput, { command: 'rm -rf /tmp/scratch/x' });

  const plain = claudeReply(draft, { type: 'approved' }) as typeof edited;
  assert.deepEqual(plain.response.response.updatedInput, { command: 'rm -rf /tmp/scratch' });
});

test("native sessions — Claude's own store is listed, titled, and newest first", async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-claude-home-'));
  const cwd = '/work/my.project';
  const dir = join(home, '.claude', 'projects', encodeProjectDir(cwd));
  await mkdir(dir, { recursive: true });
  try {
    assert.equal(encodeProjectDir(cwd), '-work-my-project');
    await writeFile(
      join(dir, 'older.jsonl'),
      `${JSON.stringify({ type: 'user', message: { content: 'Plan the migration' } })}\n`,
    );
    await writeFile(
      join(dir, 'newer.jsonl'),
      [
        JSON.stringify({ type: 'user', message: { content: 'first message' } }),
        JSON.stringify({ type: 'summary', summary: 'Database migration' }),
      ].join('\n'),
    );
    await utimes(join(dir, 'older.jsonl'), new Date(1_000), new Date(1_000));
    await utimes(join(dir, 'newer.jsonl'), new Date(9_000), new Date(9_000));

    const found = await listClaudeSessions({ cwd, env: { HOME: home } });
    assert.deepEqual(
      found.map((s) => [s.nativeId, s.title]),
      [
        ['newer', 'Database migration'],
        ['older', 'Plan the migration'],
      ],
    );
    assert.equal(found[0]?.cwd, cwd);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('native sessions — a missing store is an empty list, not an error', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-claude-empty-'));
  try {
    assert.deepEqual(await listClaudeSessions({ cwd: '/nowhere', env: { HOME: home } }), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
