/**
 * Approvals are pinned to content, survive across instances, and fail closed.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApprovalPins } from '../src/approval-pins.ts';
import { runShellCommand } from '../src/shell-command.ts';

test('a pin holds only for the approved digest, and a corrupt store approves nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pins-'));
  const storePath = join(dir, 'code-trust.json');
  try {
    const pins = createApprovalPins({ storePath });
    const reader = createApprovalPins({ storePath });
    assert.equal(await reader.verdict('/workspace/a', 'one'), 'unapproved');
    await Promise.all([pins.approve('/workspace/a', 'one'), pins.approve('/workspace/b', 'two')]);
    assert.equal(await reader.verdict('/workspace/a', 'one'), 'approved');
    assert.equal(await reader.verdict('/workspace/a', 'other'), 'changed');
    assert.equal(await reader.verdict('/workspace/b', 'two'), 'approved');
    await writeFile(storePath, '{broken');
    assert.equal(await reader.verdict('/workspace/a', 'one'), 'unapproved');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a shell command reports its status and output tail, and is stopped at the deadline', async () => {
  const options = { cwd: tmpdir(), env: { PATH: process.env['PATH'], GREETING: 'hi' }, timeoutMs: 10_000 };
  const windows = process.platform === 'win32';
  const failing = windows
    ? 'echo %GREETING%& echo oops 1>&2& exit 7'
    : 'echo "$GREETING"; echo oops >&2; exit 7';
  const failed = await runShellCommand(failing, options);
  assert.equal(failed.exitCode, 7);
  assert.equal(failed.timedOut, false);
  assert.match(failed.output, /hi/);
  assert.match(failed.output, /oops/);
  // Windows stops only `cmd.exe`, not its children, so keep that child short.
  const slowCommand = windows ? 'ping -n 3 127.0.0.1 >NUL' : 'sleep 30';
  const slow = await runShellCommand(slowCommand, { ...options, timeoutMs: 200 });
  assert.equal(slow.timedOut, true);
  assert.notEqual(slow.exitCode, 0);
});
