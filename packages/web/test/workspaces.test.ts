/**
 * Folderless workspaces, strict non-orphan session ownership, cascade deletion,
 * per-session drafts, prompt history, and git-worktree management tests.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { openSqlDatabase } from '@dirijen/runtime';
import { parseWorktreePorcelain } from '../src/server/git/git-worktree.ts';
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

test('folderless workspaces own sessions strictly, reject orphans, and cascade delete cleanly in SQLite', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ws-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dirA = await realpath(await mkdtemp(join(root, 'repo-a-')));
  const dirB = await realpath(await mkdtemp(join(root, 'docs-b-')));

  const b = await boot();
  t.after(() => b.dispose());

  // Creating a session without a workspaceId fails (never creates an auto-workspace or orphan).
  const noWs = await b.call('/api/sessions', post({ adapterId: 'demo', cwd: dirA }));
  assert.equal(noWs.status, 400);
  const missingWs = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: dirA, workspaceId: 'ws_nope' }),
  );
  assert.equal(missingWs.status, 404);
  assert.equal((await b.call('/api/workspaces')).body.length, 0);

  // Create folderless workspace requiring only `name`.
  const created = await b.call('/api/workspaces', post({ name: 'Platform' }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.name, 'Platform');
  assert.equal('folders' in created.body, false);
  assert.equal('cwd' in created.body, false);

  // Multiple sessions with arbitrary working folders live strictly under the chosen workspace.
  const s1 = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: dirA, workspaceId: created.body.id }),
  );
  const s2 = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: dirB, workspaceId: created.body.id }),
  );
  assert.equal(s1.status, 201);
  assert.equal(s2.status, 201);
  assert.equal(s1.body.workspaceId, created.body.id);
  assert.equal(s2.body.workspaceId, created.body.id);

  const filtered = await b.call(`/api/sessions?workspaceId=${created.body.id}`);
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.length, 2);

  // Draft retention + past prompt history persisted in SQLite (`dirijen.db`).
  const draftRes = await b.call(`/api/sessions/${s1.body.id}/draft`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'unsent typed draft' }),
  });
  assert.equal(draftRes.status, 200);
  const fetchedDraft = await b.call(`/api/sessions/${s1.body.id}/draft`);
  assert.equal(fetchedDraft.body.text, 'unsent typed draft');

  const promptRes = await b.call(`/api/sessions/${s1.body.id}/prompt`, post({ text: 'first sent prompt' }));
  assert.equal(promptRes.status, 202);
  const clearedDraft = await b.call(`/api/sessions/${s1.body.id}/draft`);
  assert.equal(clearedDraft.body.text, '');
  const historyRes = await b.call(`/api/prompts/history?sessionId=${s1.body.id}`);
  assert.equal(historyRes.status, 200);
  assert.equal(historyRes.body[0]?.text, 'first sent prompt');

  // Rename workspace.
  const updated = await b.call(`/api/workspaces/${created.body.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Platform v2' }),
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.name, 'Platform v2');

  // Deleting workspace cascades to all sessions (zero orphaned sessions remain).
  const removed = await b.call(`/api/workspaces/${created.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  assert.equal((await b.call(`/api/workspaces/${created.body.id}`)).status, 404);
  assert.equal((await b.call('/api/sessions')).body.length, 0);
  assert.equal((await b.call(`/api/sessions/${s1.body.id}`)).status, 404);

  const db = openSqlDatabase(join(b.stateDir, 'dirijen.db'), { readonly: true });
  const wsRows = db.prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number };
  const metaRows = db.prepare('SELECT COUNT(*) AS n FROM session_meta').get() as { n: number };
  db.close();
  assert.equal(wsRows.n, 0);
  assert.equal(metaRows.n, 0);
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

  // 1b. The folder picker can create a folder, then reports it on the next visit.
  const createdFolder = await b.call('/api/fs/dirs', post({ parent: root, name: 'new-folder' }));
  assert.equal(createdFolder.status, 201, JSON.stringify(createdFolder.body));
  assert.equal(createdFolder.body.path, join(await realpath(root), 'new-folder'));
  assert.equal((await stat(createdFolder.body.path)).isDirectory(), true);

  const duplicateFolder = await b.call('/api/fs/dirs', post({ parent: root, name: 'new-folder' }));
  assert.equal(duplicateFolder.status, 409);

  const traversalFolder = await b.call('/api/fs/dirs', post({ parent: root, name: '../escape' }));
  assert.equal(traversalFolder.status, 400);

  // 2. Create workspace and start a session on `mainDir`, then create and remove a linked worktree.
  const ws = await b.call('/api/workspaces', post({ name: 'Repo' }));
  assert.equal(ws.status, 201);
  const ses = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: mainDir, workspaceId: ws.body.id }),
  );
  assert.equal(ses.status, 201);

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
});

test('POST /api/sessions/:id/workspace reassigns sessions and rejects unassigning (null/blank)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ws-move-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dirA = await realpath(await mkdtemp(join(root, 'alpha-')));
  const b = await boot();
  t.after(() => b.dispose());

  const wsA = await b.call('/api/workspaces', post({ name: 'Alpha' }));
  const wsB = await b.call('/api/workspaces', post({ name: 'Beta' }));
  assert.equal(wsA.status, 201);
  assert.equal(wsB.status, 201);

  const created = await b.call(
    '/api/sessions',
    post({ adapterId: 'demo', cwd: dirA, workspaceId: wsA.body.id, title: 'Movable' }),
  );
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

  // Unknown workspace fails with 404; blank or null workspaceId fails with 400 (cannot orphan session).
  assert.equal(
    (await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: 'ws_missing' }))).status,
    404,
  );
  assert.equal(
    (await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: '   ' }))).status,
    400,
  );
  assert.equal(
    (await b.call(`/api/sessions/${created.body.id}/workspace`, post({ workspaceId: null }))).status,
    400,
  );
});
