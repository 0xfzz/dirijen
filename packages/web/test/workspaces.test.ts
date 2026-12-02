/**
 * Multi-folder workspaces and git-worktree subworkspace discovery & grouping.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseWorktreePorcelain } from '../src/server/git-worktree.ts';
import { boot, post } from './helpers.ts';

const execFileAsync = promisify(execFile);

async function initGitRepoWithWorktree(baseDir: string): Promise<{ mainDir: string; worktreeDir: string }> {
  const mainDir = await mkdtemp(join(baseDir, 'repo-main-'));
  const worktreeDir = join(baseDir, 'repo-wt-feat');

  await execFileAsync('git', ['init', '-b', 'main', mainDir]);
  await execFileAsync('git', ['-C', mainDir, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', mainDir, 'config', 'user.name', 'Test User']);
  await writeFile(join(mainDir, 'README.md'), 'hello\n', 'utf8');
  await execFileAsync('git', ['-C', mainDir, 'add', 'README.md']);
  await execFileAsync('git', ['-C', mainDir, 'commit', '-m', 'init']);
  await execFileAsync('git', ['-C', mainDir, 'worktree', 'add', '-b', 'feat/subws', worktreeDir]);

  return {
    mainDir: await realpath(mainDir),
    worktreeDir: await realpath(worktreeDir),
  };
}

test('parseWorktreePorcelain parses main, linked branch, detached, and skips bare worktrees', () => {
  const sample = [
    'worktree /tmp/bare.git',
    'bare',
    '',
    'worktree /tmp/app',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /tmp/app-auth',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/feat/auth',
    '',
    'worktree /tmp/app-hotfix',
    'HEAD 3333333333333333333333333333333333333333',
    'detached',
    '',
  ].join('\n');

  const parsed = parseWorktreePorcelain(sample);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    cwd: '/tmp/app',
    repoRoot: '/tmp/app',
    name: 'app',
    branch: 'main',
    isMainWorktree: true,
  });
  assert.deepEqual(parsed[1], {
    cwd: '/tmp/app-auth',
    repoRoot: '/tmp/app',
    name: 'feat/auth',
    branch: 'feat/auth',
    isMainWorktree: false,
  });
  assert.deepEqual(parsed[2], {
    cwd: '/tmp/app-hotfix',
    repoRoot: '/tmp/app',
    name: 'app-hotfix',
    detached: true,
    isMainWorktree: false,
  });
});

test('multi-folder workspace groups sessions across folders and discovers git worktree subworkspaces', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ws-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { mainDir, worktreeDir } = await initGitRepoWithWorktree(root);
  const extraDir = await realpath(await mkdtemp(join(root, 'docs-')));

  const b = await boot();
  t.after(() => b.dispose());

  // Create one multi-folder workspace combining a git repo and a separate docs folder.
  const created = await b.call('/api/workspaces', post({ name: 'Platform', folders: [mainDir, extraDir] }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.name, 'Platform');
  assert.deepEqual(created.body.folders, [mainDir, extraDir]);

  const subs = created.body.subworkspaces as Array<{ cwd: string; kind: string; branch?: string }>;
  assert.ok(Array.isArray(subs));
  assert.ok(subs.some((s) => s.cwd === mainDir && s.kind === 'folder' && s.branch === 'main'));
  assert.ok(subs.some((s) => s.cwd === worktreeDir && s.kind === 'worktree' && s.branch === 'feat/subws'));
  assert.ok(subs.some((s) => s.cwd === extraDir && s.kind === 'folder'));

  // Sessions started in mainDir, its linked git worktree, and extraDir all map to the same workspaceId.
  const sMain = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: mainDir }));
  const sWt = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: worktreeDir }));
  const sExtra = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: extraDir }));
  assert.equal(sMain.status, 201);
  assert.equal(sWt.status, 201);
  assert.equal(sExtra.status, 201);
  assert.equal(sMain.body.workspaceId, created.body.id);
  assert.equal(sWt.body.workspaceId, created.body.id);
  assert.equal(sExtra.body.workspaceId, created.body.id);

  // Filter sessions by workspaceId.
  const filtered = await b.call(`/api/sessions?workspaceId=${created.body.id}`);
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.length, 3);

  // Update workspace name & folders (remove extraDir), and delete cleanly.
  const updated = await b.call(`/api/workspaces/${created.body.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Core Only', folders: [mainDir] }),
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.name, 'Core Only');
  assert.deepEqual(updated.body.folders, [mainDir]);

  const removed = await b.call(`/api/workspaces/${created.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const missing = await b.call(`/api/workspaces/${created.body.id}`);
  assert.equal(missing.status, 404);
});

test('GET /api/fs/dirs and POST/DELETE /api/workspaces/:id/worktrees support browsing and managing worktrees', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ws-wt-manage-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { mainDir, worktreeDir } = await initGitRepoWithWorktree(root);
  const b = await boot();
  t.after(() => b.dispose());

  // 1. Directory browser marks git repos and linked worktrees accurately.
  const listed = await b.call(`/api/fs/dirs?path=${encodeURIComponent(root)}`);
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.path, await realpath(root));
  const entries = listed.body.entries as Array<{
    name: string;
    path: string;
    isGitRepo: boolean;
    isWorktree: boolean;
  }>;
  const mainEntry = entries.find((e) => e.path === mainDir);
  const wtEntry = entries.find((e) => e.path === worktreeDir);
  assert.ok(mainEntry?.isGitRepo && !mainEntry.isWorktree);
  assert.ok(wtEntry?.isGitRepo && wtEntry.isWorktree);

  // 2. Create workspace on mainDir, then create and delete a linked git worktree via HTTP.
  const ws = await b.call('/api/workspaces', post({ name: 'Repo', folders: [mainDir] }));
  assert.equal(ws.status, 201);

  const added = await b.call(
    `/api/workspaces/${ws.body.id}/worktrees`,
    post({ branch: 'feat/created-via-ui' }),
  );
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal(added.body.subworkspace.kind, 'worktree');
  assert.equal(added.body.subworkspace.branch, 'feat/created-via-ui');

  const afterRemove = await b.call(`/api/workspaces/${ws.body.id}/worktrees`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ worktreeCwd: added.body.subworkspace.cwd }),
  });
  assert.equal(afterRemove.status, 200, JSON.stringify(afterRemove.body));
  assert.ok(
    !(afterRemove.body.subworkspaces as Array<{ branch?: string }>).some(
      (sub) => sub.branch === 'feat/created-via-ui',
    ),
  );
});

test('POST /api/sessions/:id/workspace reassigns sessions across workspaces and validates errors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ws-move-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dirA = await realpath(await mkdtemp(join(root, 'alpha-')));
  const dirB = await realpath(await mkdtemp(join(root, 'beta-')));
  const b = await boot();
  t.after(() => b.dispose());

  const wsA = await b.call('/api/workspaces', post({ name: 'Alpha', folders: [dirA] }));
  const wsB = await b.call('/api/workspaces', post({ name: 'Beta', folders: [dirB] }));
  assert.equal(wsA.status, 201);
  assert.equal(wsB.status, 201);

  const created = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: dirA, title: 'Movable' }));
  assert.equal(created.status, 201);
  assert.equal(created.body.workspaceId, wsA.body.id);

  // Move session from Alpha to Beta (cwd remains dirA while workspaceId updates).
  const moved = await b.call(
    `/api/sessions/${created.body.id}/workspace`,
    post({ workspaceId: wsB.body.id }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.workspaceId, wsB.body.id);
  assert.equal(moved.body.cwd, dirA);

  const inBeta = await b.call(`/api/sessions?workspaceId=${wsB.body.id}`);
  assert.equal(inBeta.status, 200);
  assert.deepEqual(
    (inBeta.body as Array<{ id: string }>).map((s) => s.id),
    [created.body.id],
  );

  // Unknown workspace fails with 404; blank workspaceId fails with 400.
  assert.equal(
    (await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: 'ws_missing' }))).status,
    404,
  );
  assert.equal(
    (await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: '   ' }))).status,
    400,
  );

  // Passing null clears explicit assignment and falls back to cwd workspace (Alpha).
  const reset = await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: null }));
  assert.equal(reset.status, 200);
  assert.equal(reset.body.workspaceId, wsA.body.id);
});
