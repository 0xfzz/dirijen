/**
 * The repository lock against real files and processes.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { processStartId } from '@dirijen/platform';
import { CoordError, createRepositoryLock, withLockFile } from '../src/index.ts';
import { git, withFixture } from './git-fixture.ts';

const locked = (error: unknown) => error instanceof CoordError && error.code === 'WORKTREE_UNAVAILABLE';

test('a live process is never stolen from, and a killed one is taken over', () =>
  withFixture({}, async ({ repo }) => {
    const holder = spawn(
      process.execPath,
      [fileURLToPath(new URL('repo-lock-holder.ts', import.meta.url)), repo],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    const lock = join(repo, '.git', 'dirijen.lock');
    try {
      await once(holder.stdout, 'data');
      const held = readFileSync(lock, 'utf8');
      await assert.rejects(
        createRepositoryLock({ waitMs: 200 })(repo, async () => {}),
        locked,
      );
      assert.equal(readFileSync(lock, 'utf8'), held);
    } finally {
      holder.kill('SIGKILL');
      await once(holder, 'exit');
    }
    let ran = false;
    await createRepositoryLock({ waitMs: 5_000 })(repo, async () => {
      ran = true;
    });
    assert.equal(ran, true);
    assert.equal(existsSync(lock), false);
  }));

test('a recycled pid does not keep the lock alive', { skip: processStartId(process.pid) === undefined }, () =>
  withFixture({}, async ({ repo }) => {
    const lock = join(repo, '.git', 'dirijen.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startId: 'another-boot/1', token: 'abc' }));
    assert.equal(await withLockFile(lock, async () => 'taken', { waitMs: 2_000 }), 'taken');
  }),
);

test('an unreadable lock is reported, not removed', () =>
  withFixture({}, async ({ repo }) => {
    const lock = join(repo, '.git', 'dirijen.lock');
    writeFileSync(lock, '{"pid":');
    await assert.rejects(
      withLockFile(lock, async () => {}, { waitMs: 100 }),
      /unreadable/,
    );
    assert.equal(readFileSync(lock, 'utf8'), '{"pid":');
  }));

test('linked worktrees share the repository lock, and it is released on failure', () =>
  withFixture({}, async ({ dir, repo }) => {
    const linked = join(dir, 'linked');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
    const lock = createRepositoryLock({ waitMs: 100 });
    await assert.rejects(
      lock(linked, async () => {
        assert.equal(existsSync(join(repo, '.git', 'dirijen.lock')), true);
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(existsSync(join(repo, '.git', 'dirijen.lock')), false);
  }));

test('worktree operations wait for another holder of the lock', () =>
  withFixture({}, async (fixture) => {
    const lock = join(fixture.repo, '.git', 'dirijen.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'other' }));
    let created = false;
    const creating = fixture.lease('queued').then(() => {
      created = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(created, false);
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1, token: 'dead' }));
    await creating;
    assert.equal(created, true);
  }));
