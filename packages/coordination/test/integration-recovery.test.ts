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
import { createWorkspaceIntegrator } from '../src/integrate/workspace.ts';
import { createJournal } from '../src/journal.ts';
import { createKeyedMutex } from '../src/lock/keyed-mutex.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initRepo(dir: string): string {
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), '# Integration\n', 'utf8');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-m', 'init');
  return repo;
}

test('workspace integration marks and journals before cleanup and survives reopen', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-integration-before-cleanup-'));
  const repo = initRepo(dir);
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  const journal = createJournal({ store: service.store });
  let reopened: ReturnType<typeof createCoordService> | undefined;
  let reopenedJournal: ReturnType<typeof createJournal> | undefined;
  t.after(async () => {
    reopenedJournal?.close();
    await reopened?.close();
    journal.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const participantId = 'p_integration_worker' as ParticipantId;
  const rootId = 'p_root' as ParticipantId;
  const lease = await service.workspace.create({
    rootCwd: repo,
    participantId,
    rootId,
    slug: 'worker-integration',
  });
  const createdAt = 1;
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
    createdAt,
    updatedAt: createdAt,
  });
  writeFileSync(join(lease.worktreePath, 'integrated.txt'), 'worker result\n', 'utf8');
  const calls: string[] = [];
  const mark = service.store.markWorkspaceIntegrated;
  service.store.markWorkspaceIntegrated = (id, ts) => {
    calls.push('commit');
    assert.equal(existsSync(lease.worktreePath), true, 'source survives until the durable checkpoint');
    return mark(id, ts);
  };
  journal.subscribe((event) => {
    calls.push(event.type);
    assert.equal(service.store.getWorkspaceByParticipant(participantId)?.integratedAt, 1234);
  });
  const workspace = {
    ...service.workspace,
    integrate: async (...args: Parameters<typeof service.workspace.integrate>) => {
      calls.push('apply');
      assert.equal(args[1].keepWorktree, true);
      return service.workspace.integrate(...args);
    },
  };
  const integrate = createWorkspaceIntegrator({
    store: service.store,
    journal,
    workspace,
    now: () => 1234,
    withLock: createKeyedMutex(),
  });
  const outcome = await integrate(participantId, { strategy: 'merge' });
  assert.equal(outcome.status, 'integrated');
  assert.deepEqual(calls, ['apply', 'commit', 'workspace.integrated']);
  assert.equal(existsSync(lease.worktreePath), false);
  assert.equal(readFileSync(join(repo, 'integrated.txt'), 'utf8'), 'worker result\n');
  await journal.close();
  await service.close();
  reopened = createCoordService({ path: coordDbPath(stateDir), stateDir });
  reopenedJournal = createJournal({ store: reopened.store });
  assert.equal(reopened.store.getParticipant(participantId)?.workspace?.integratedAt, 1234);
  await assert.rejects(
    createWorkspaceIntegrator({
      store: reopened.store,
      journal: reopenedJournal,
      workspace: reopened.workspace,
      now: () => 1234,
      withLock: createKeyedMutex(),
    })(participantId, { strategy: 'merge' }),
    (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
  );
});

test('journal failure rolls back the marker and leaves a retryable source after reopening', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-integration-rollback-'));
  const repo = initRepo(dir);
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  const journal = createJournal({ store: service.store });
  let reopened: ReturnType<typeof createCoordService> | undefined;
  let retryJournal: ReturnType<typeof createJournal> | undefined;
  t.after(async () => {
    retryJournal?.close();
    await reopened?.close();
    journal.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const participantId = 'p_rollback_worker' as ParticipantId;
  const rootId = 'p_root' as ParticipantId;
  const lease = await service.workspace.create({
    rootCwd: repo,
    participantId,
    rootId,
    slug: 'worker-rollback',
  });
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
    createdAt: 0,
    updatedAt: 0,
  });
  writeFileSync(join(lease.worktreePath, 'repair.txt'), 'repair this\n', 'utf8');
  const append = service.store.appendEvent;
  service.store.appendEvent = () => {
    throw new Error('injected journal failure');
  };
  const integrate = createWorkspaceIntegrator({
    store: service.store,
    journal,
    workspace: service.workspace,
    now: () => 77,
    withLock: createKeyedMutex(),
  });
  await assert.rejects(integrate(participantId, { strategy: 'merge' }), /injected journal failure/);
  assert.equal(service.store.getWorkspaceByParticipant(participantId)?.integratedAt, null);
  assert.equal(service.store.readEvents({ types: ['workspace.integrated'] }).events.length, 0);
  assert.equal(existsSync(lease.worktreePath), true);

  service.store.appendEvent = append;
  await service.close();
  reopened = createCoordService({ path: coordDbPath(stateDir), stateDir });
  retryJournal = createJournal({ store: reopened.store });
  assert.equal(reopened.store.getWorkspaceByParticipant(participantId)?.integratedAt, null);
  const retry = createWorkspaceIntegrator({
    store: reopened.store,
    journal: retryJournal,
    workspace: reopened.workspace,
    now: () => 88,
    withLock: createKeyedMutex(),
  });
  const result = await retry(participantId, { strategy: 'merge' });
  assert.equal(result.status, 'integrated');
  assert.equal(reopened.store.getWorkspaceByParticipant(participantId)?.integratedAt, 88);
  assert.equal(reopened.store.readEvents({ types: ['workspace.integrated'] }).events.length, 1);
  assert.equal(existsSync(lease.worktreePath), false);
  assert.equal(readFileSync(join(repo, 'repair.txt'), 'utf8'), 'repair this\n');
});

test('after-hook and cleanup errors retain committed outcome and are both reported', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-integration-hook-failure-'));
  const repo = initRepo(dir);
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  const journal = createJournal({ store: service.store });
  t.after(async () => {
    journal.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const participantId = 'p_hook_worker' as ParticipantId;
  const rootId = 'p_root' as ParticipantId;
  const lease = await service.workspace.create({ rootCwd: repo, participantId, rootId, slug: 'worker-hook' });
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
    createdAt: 0,
    updatedAt: 0,
  });
  const calls: string[] = [];
  const hookFailure = new Error('observer failed');
  const cleanupFailure = new Error('cleanup failed');
  const workspace = {
    ...service.workspace,
    integrate: async () => {
      calls.push('apply');
      return { status: 'integrated' as const };
    },
    discard: async () => {
      calls.push('cleanup');
      throw cleanupFailure;
    },
  };
  journal.subscribe(() => calls.push('journal'));
  const integrate = createWorkspaceIntegrator({
    store: service.store,
    journal,
    workspace,
    hooks: {
      afterIntegrate: async () => {
        calls.push('hook');
        throw hookFailure;
      },
    },
    now: () => 9,
    withLock: createKeyedMutex(),
  });
  await assert.rejects(integrate(participantId, { strategy: 'merge' }), (error: unknown) => {
    if (!(error instanceof AggregateError)) return false;
    assert.deepEqual(error.errors, [hookFailure, cleanupFailure]);
    assert.equal(error.cause, hookFailure);
    return true;
  });
  assert.deepEqual(calls, ['apply', 'journal', 'hook', 'cleanup']);
  assert.equal(service.store.getWorkspaceByParticipant(participantId)?.integratedAt, 9);
  assert.equal(service.store.readEvents({ types: ['workspace.integrated'] }).events.length, 1);
  assert.equal(existsSync(lease.worktreePath), true);
});
