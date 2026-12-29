import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { GitPanelScope } from '@dirijen/web-sdk';
import { readGitBlobUncached } from '../src/server/git/git-panel-blob.ts';
import { readGitPatchesUncached } from '../src/server/git/git-panel-patches.ts';
import { readGitStatusUncached } from '../src/server/git/git-panel-status.ts';

const execFileAsync = promisify(execFile);
const IDENTITY = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];

test('a flag-shaped commit never reaches git', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-git-injection-'));
  try {
    const git = (...args: string[]) =>
      execFileAsync('git', ['-C', dir, ...IDENTITY, '-c', 'commit.gpgSign=false', ...args]);
    await git('init');
    await writeFile(join(dir, 'a.txt'), 'a\n');
    await git('add', 'a.txt');
    await git('commit', '-m', 'one', '--no-verify');

    const victim = join(dir, 'victim');
    const scope: GitPanelScope = { sessionId: 's1', mode: 'commit', commit: `--output=${victim}` };

    await readGitPatchesUncached(dir, scope, ['a.txt']);
    await readGitStatusUncached(dir, scope);
    await readGitBlobUncached(dir, 'new', 'a.txt', scope);
    await assert.rejects(() => access(victim), 'git must not have created the --output target');

    // A real SHA still resolves through the same argument form.
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    const valid: GitPanelScope = { sessionId: 's1', mode: 'commit', commit: head };
    const patches = await readGitPatchesUncached(dir, valid, ['a.txt']);
    assert.equal(patches.state, 'ok');
    assert.match(patches.state === 'ok' ? patches.patches : '', /^\+a$/m);
    const blob = await readGitBlobUncached(dir, 'new', 'a.txt', valid);
    assert.deepEqual(blob, { state: 'ok', text: 'a\n', truncated: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
