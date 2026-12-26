import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CoordError,
  coordDbPath,
  createCoordService,
  type ParticipantId,
  participantAddress,
} from '../src/index.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initTempRepo(dir: string): string {
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), '# Repo\n', 'utf8');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-m', 'init');
  return repo;
}

test('workspace: non-git fails fast with WORKTREE_UNAVAILABLE', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-ws-nongit-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  try {
    await assert.rejects(
      () =>
        service.workspace.create({
          rootCwd: dir,
          participantId: 'p_1' as ParticipantId,
          rootId: 'p_root' as ParticipantId,
          slug: 'worker',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'WORKTREE_UNAVAILABLE',
    );
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace: parallel isolated edits, base-relative diff, serialized merge, and conflict preservation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-ws-'));
  const stateDir = join(dir, 'state');
  const repo = initTempRepo(dir);
  // A pre-existing .agents/skills directory must NOT be copied into worktrees by default.
  mkdirSync(join(repo, '.agents', 'skills', 'dirijen-agent'), { recursive: true });
  writeFileSync(join(repo, '.agents', 'skills', 'dirijen-agent', 'SKILL.md'), '# Skill\n', 'utf8');

  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  try {
    const leaseA = await service.workspace.create({
      rootCwd: repo,
      participantId: 'p_a' as ParticipantId,
      rootId: 'p_root' as ParticipantId,
      slug: 'worker-a',
    });
    const leaseB = await service.workspace.create({
      rootCwd: repo,
      participantId: 'p_b' as ParticipantId,
      rootId: 'p_root' as ParticipantId,
      slug: 'worker-b',
    });

    // Default seeding is disabled in dirijen-authored worktrees.
    assert.equal(leaseA.seededSkillPath, undefined);
    assert.equal(
      existsSync(join(leaseA.worktreePath, '.agents', 'skills', 'dirijen-agent', 'SKILL.md')),
      false,
    );

    // Worker A commits a file AND has uncommitted edits
    writeFileSync(join(leaseA.worktreePath, 'a.txt'), 'from A commit\n', 'utf8');
    git(leaseA.worktreePath, 'config', 'user.name', 'Worker A');
    git(leaseA.worktreePath, 'config', 'user.email', 'a@example.com');
    git(leaseA.worktreePath, 'add', 'a.txt');
    git(leaseA.worktreePath, 'commit', '-m', 'add a.txt');
    writeFileSync(join(leaseA.worktreePath, 'a2.txt'), 'uncommitted A\n', 'utf8');

    // Worker B edits README.md cleanly, then we'll also test conflict with Worker C
    writeFileSync(join(leaseB.worktreePath, 'b.txt'), 'from B\n', 'utf8');

    const diffA = await service.workspace.diff(leaseA);
    assert.ok(diffA.stat.includes('a.txt'), 'base-relative diff includes committed child file');
    assert.ok(diffA.untracked.includes('a2.txt'));
    assert.ok(!diffA.untracked.includes('.agents/skills/dirijen-agent/SKILL.md'));

    // Serialized concurrent integrate of A and B
    const [resA, resB] = await Promise.all([
      service.workspace.integrate(leaseA, { strategy: 'merge' }),
      service.workspace.integrate(leaseB, { strategy: 'merge' }),
    ]);
    assert.equal(resA.status, 'integrated');
    assert.equal(resB.status, 'integrated');

    assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'from A commit\n');
    assert.equal(readFileSync(join(repo, 'a2.txt'), 'utf8'), 'uncommitted A\n');
    assert.equal(readFileSync(join(repo, 'b.txt'), 'utf8'), 'from B\n');

    // Worktrees and branches cleaned up on success
    assert.equal(existsSync(leaseA.worktreePath), false);
    assert.equal(existsSync(leaseB.worktreePath), false);

    // Conflict preservation: C edits a.txt differently from main
    const leaseC = await service.workspace.create({
      rootCwd: repo,
      participantId: 'p_c' as ParticipantId,
      rootId: 'p_root' as ParticipantId,
      slug: 'worker-c',
    });
    writeFileSync(join(repo, 'conflict.txt'), 'main version\n', 'utf8');
    git(repo, 'add', 'conflict.txt');
    git(repo, 'commit', '-m', 'main conflict.txt');

    writeFileSync(join(leaseC.worktreePath, 'conflict.txt'), 'worker C version\n', 'utf8');
    const resC = await service.workspace.integrate(leaseC, { strategy: 'merge' });
    assert.equal(resC.status, 'conflict');
    assert.equal(existsSync(leaseC.worktreePath), true, 'conflict preserves worktree');
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('integrateWorkspace serializes concurrent callers and marks the lease once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-ws-int-lock-'));
  const stateDir = join(dir, 'state');
  const repo = initTempRepo(dir);
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  try {
    const participantId = 'p_worker_int' as ParticipantId;
    const rootId = 'p_root' as ParticipantId;
    const lease = await service.workspace.create({
      rootCwd: repo,
      participantId,
      rootId,
      slug: 'worker-int',
    });
    const timestamp = Date.now();
    service.store.putParticipant({
      id: participantId,
      address: participantAddress(participantId),
      rootId,
      parentId: rootId,
      depth: 1,
      role: 'worker',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: repo,
      state: 'completed',
      turnCount: 0,
      workspace: lease,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeFileSync(join(lease.worktreePath, 'integrated.txt'), 'hello from worker\n', 'utf8');

    const outcomes = await Promise.allSettled([
      service.integrateWorkspace(participantId, { strategy: 'merge' }),
      service.integrateWorkspace(participantId, { strategy: 'merge' }),
    ]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const reason = rejected[0]?.status === 'rejected' ? rejected[0].reason : undefined;
    assert.ok(reason instanceof CoordError && reason.code === 'INVALID_STATE');
    assert.equal(readFileSync(join(repo, 'integrated.txt'), 'utf8'), 'hello from worker\n');
    const persisted = service.store.getWorkspaceByParticipant(participantId);
    assert.notEqual(persisted?.integratedAt, null);
    const integratedEvents = service.store.readEvents({
      rootId,
      types: ['workspace.integrated'],
    }).events;
    assert.equal(integratedEvents.length, 1);
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
