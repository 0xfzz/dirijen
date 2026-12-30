/**
 * Worktree provisioning: nothing in `.dirijen/worktree.json` applies until a person
 * approved those bytes, and copied files never leave the repository or enter commits.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApprovalPins } from '@dirijen/platform';
import {
  approveWorktreeConfig,
  CoordError,
  type CoordServiceOptions,
  type ParticipantId,
} from '../src/index.ts';
import { type Fixture, git, withFixture, write } from './git-fixture.ts';

const failsWith = (code: string, pattern: RegExp) => (error: unknown) =>
  error instanceof CoordError && error.code === code && pattern.test(error.message);

interface Provisioned extends Fixture {
  configure(config: unknown): void;
  approve(): Promise<unknown>;
}

async function withApprovals(
  body: (fixture: Provisioned) => Promise<void>,
  options: Partial<CoordServiceOptions> = {},
): Promise<void> {
  // The store lives beside, never inside, the repository under test.
  let storePath = '';
  const approvals = {
    verdict: (key: string, digest: string) => createApprovalPins({ storePath }).verdict(key, digest),
    approve: (key: string, digest: string) => createApprovalPins({ storePath }).approve(key, digest),
  };
  await withFixture({ approvals, ...options }, async (fixture) => {
    storePath = join(fixture.dir, 'code-trust.json');
    write(fixture.repo, '.gitignore', '.env*\nbuilt/\n');
    git(fixture.repo, 'add', '-A');
    git(fixture.repo, 'commit', '-q', '-m', 'chore: ignore env');
    await body({
      ...fixture,
      configure: (config) =>
        write(
          fixture.repo,
          '.dirijen/worktree.json',
          typeof config === 'string' ? config : JSON.stringify(config),
        ),
      approve: () => approveWorktreeConfig(fixture.repo, approvals),
    });
  });
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

test('an unapproved or changed config runs nothing and creates nothing', () =>
  withApprovals(async (fixture) => {
    const marker = join(fixture.dir, 'ran');
    fixture.configure({ setup: `touch "${marker}"` });
    await assert.rejects(fixture.lease('first'), failsWith('UNAUTHORISED', /never approved/));
    await fixture.approve();
    fixture.configure({ setup: `touch "${marker}" && true` });
    await assert.rejects(fixture.lease('second'), failsWith('UNAUTHORISED', /changed since approval/));
    assert.equal(existsSync(marker), false);
    assert.equal(git(fixture.repo, 'worktree', 'list').split('\n').length, 1);
  }));

test('without an approval store no config is honoured', () =>
  withFixture({}, async (fixture) => {
    write(fixture.repo, '.dirijen/worktree.json', '{"setup":"true"}');
    await assert.rejects(fixture.lease('denied'), failsWith('UNAUTHORISED', /not approved/));
  }));

test('malformed and unknown config is rejected with the reason', () =>
  withApprovals(async (fixture) => {
    for (const [config, reason] of [
      ['{', /JSON/i],
      ['[]', /expected an object/],
      [{ teardown: 'true' }, /teardown/],
      [{ copy: ['../secrets'] }, /inside the repository/],
      [{ copy: ['/etc/hosts'] }, /inside the repository/],
      [{ port: { base: 80 } }, /port\.base/],
      [{ setup: [''] }, /setup/],
    ] as const) {
      fixture.configure(config);
      await assert.rejects(fixture.lease('bad'), failsWith('INVALID_STATE', reason));
    }
  }));

test('an approved config copies allowlisted files, assigns a port and runs setup', () =>
  withApprovals(async (fixture) => {
    fixture.configure({
      setup: ['printf "%s" "$PORT" > built-port', 'env | grep -c "^DIRIJEN_WEB_" > built-secret || true'],
      copy: ['.env*', '**/.env.local'],
      port: { base: 4000, step: 10 },
    });
    write(fixture.repo, '.env', 'KEY=1\n');
    write(fixture.repo, 'packages/app/.env.local', 'KEY=2\n');
    await fixture.approve();
    process.env['DIRIJEN_WEB_PASSWORD'] = 'host-only';

    const first = await fixture.lease('one').finally(() => delete process.env['DIRIJEN_WEB_PASSWORD']);
    const second = await fixture.lease('two');
    assert.deepEqual([first.port, second.port], [4010, 4020]);
    assert.equal(read(first.worktreePath, '.env'), 'KEY=1\n');
    assert.equal(read(first.worktreePath, 'packages/app/.env.local'), 'KEY=2\n');
    assert.equal(read(first.worktreePath, 'built-port'), '4010');
    assert.equal(read(first.worktreePath, 'built-secret').trim(), '0', 'host secrets never reach setup');
    assert.deepEqual(first.provisioned, [{ path: '.env' }, { path: 'packages/app/.env.local' }]);
    assert.deepEqual(
      fixture.service.store.getWorkspaceByParticipant(first.participantId)?.provisioned,
      first.provisioned,
    );

    // A discarded lease frees its port.
    await fixture.service.workspace.discard(first);
    assert.equal((await fixture.lease('three')).port, 4010);
    // Reusing a discarded lease's path does not revive the port it held.
    await fixture.service.workspace.discard(second);
    assert.equal((await fixture.lease('two')).port, 4020);
    assert.equal((await fixture.lease('four')).port, 4030);
  }));

test('the config comes from the main checkout, not from a participant worktree', () =>
  withApprovals(async (fixture) => {
    fixture.configure({ setup: 'true' });
    await fixture.approve();
    const parent = await fixture.lease('parent');
    const marker = join(fixture.dir, 'ran');
    write(parent.worktreePath, '.dirijen/worktree.json', JSON.stringify({ setup: `touch "${marker}"` }));
    await fixture.lease('nested', { rootCwd: parent.worktreePath });
    assert.equal(existsSync(marker), false);
  }));

test('setup is skipped when the worktree holds commits the main checkout never saw', () =>
  withApprovals(async (fixture) => {
    // `built/` is ignored, so the marker never travels through a snapshot commit.
    fixture.configure({ setup: 'mkdir -p built && touch built/marker' });
    await fixture.approve();
    const coder = await fixture.lease('coder');
    write(coder.worktreePath, 'script.sh', 'agent content\n');
    const reviewer = await fixture.lease('reviewer', { fromParticipantId: 'p_coder' as ParticipantId });
    assert.equal(existsSync(join(coder.worktreePath, 'built/marker')), true);
    assert.equal(existsSync(join(reviewer.worktreePath, 'built/marker')), false);
  }));

test('a failing setup command removes the worktree and reports its output', () =>
  withApprovals(async (fixture) => {
    fixture.configure({ setup: 'echo dependency missing >&2; exit 3' });
    await fixture.approve();
    await assert.rejects(
      fixture.lease('broken'),
      failsWith('WORKTREE_UNAVAILABLE', /exit 3[\s\S]*dependency missing/),
    );
    assert.equal(git(fixture.repo, 'worktree', 'list').split('\n').length, 1);
    assert.equal(git(fixture.repo, 'branch', '--list', 'dirijen/*'), '');
  }));

test('allowlisted links that leave the repository are not copied', () =>
  withApprovals(async (fixture) => {
    fixture.configure({ copy: ['.env*'] });
    write(fixture.dir, 'outside-secret', 'secret\n');
    symlinkSync(join(fixture.dir, 'outside-secret'), join(fixture.repo, '.env.outside'));
    write(fixture.repo, '.env', 'ok\n');
    await fixture.approve();
    const lease = await fixture.lease('links');
    assert.equal(existsSync(join(lease.worktreePath, '.env.outside')), false);
    assert.equal(read(lease.worktreePath, '.env'), 'ok\n');
    const created = fixture.service.store.readEvents({ types: ['workspace.created'] }).events.at(-1);
    assert.deepEqual(created?.data['rejected'], ['.env.outside']);
  }));

test('copied secrets stay out of commits even when git does not ignore them', () =>
  withApprovals(async (fixture) => {
    fixture.configure({ copy: ['local.secret'] });
    write(fixture.repo, 'local.secret', 'token\n');
    await fixture.approve();
    const lease = await fixture.lease('secretive');
    write(lease.worktreePath, 'work.txt', 'work\n');
    assert.deepEqual((await fixture.service.workspace.diff(lease)).untracked, ['work.txt']);
    await fixture.service.workspace.integrate(lease, { strategy: 'merge' });
    assert.equal(git(fixture.repo, 'ls-files', 'local.secret'), '');
    assert.equal(git(fixture.repo, 'ls-files', 'work.txt'), 'work.txt');
  }));

test('includeDirty carries untracked files, and only commits the ones the participant changed', () =>
  withFixture({}, async (fixture) => {
    write(fixture.repo, '.gitignore', 'ignored.log\n');
    git(fixture.repo, 'add', '-A');
    git(fixture.repo, 'commit', '-q', '-m', 'chore: ignore');
    write(fixture.repo, 'untouched.txt', 'mine\n');
    write(fixture.repo, 'nested/edited.txt', 'mine\n');
    write(fixture.repo, 'ignored.log', 'noise\n');

    const lease = await fixture.lease('dirty', { includeDirty: true });
    assert.equal(read(lease.worktreePath, 'untouched.txt'), 'mine\n');
    assert.equal(existsSync(join(lease.worktreePath, 'ignored.log')), false);

    // A stacked worktree still sees the carried work.
    const stacked = await fixture.lease('stacked', { fromParticipantId: 'p_dirty' as ParticipantId });
    assert.equal(read(stacked.worktreePath, 'untouched.txt'), 'mine\n');

    write(lease.worktreePath, 'new.txt', 'new\n');
    await fixture.service.workspace.integrate(lease, { strategy: 'patch' });
    assert.equal(git(fixture.repo, 'diff', '--cached', '--name-only'), 'new.txt');
    git(fixture.repo, 'commit', '-q', '-m', 'feat: new');

    // An edit to carried work collides with the person's own copy instead of replacing it.
    write(stacked.worktreePath, 'nested/edited.txt', 'theirs\n');
    const result = await fixture.service.workspace.integrate(stacked, { strategy: 'merge' });
    assert.equal(result.status, 'conflict');
    assert.equal(read(fixture.repo, 'nested/edited.txt'), 'mine\n');
  }));
