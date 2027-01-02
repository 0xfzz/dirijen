/**
 * Integration commits use the repository's identity, hooks and signing settings,
 * and a refusal leaves the root checkout as it was.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCliGitRunner } from '@dirijen/platform';
import { CommitRejectedError, type CommitRejectionReason } from '../src/index.ts';
import { relativeTo } from '../src/workspace/hooks.ts';
import { type Fixture, git, withFixture, write, writeScript } from './git-fixture.ts';

const rejectedFor = (reason: CommitRejectionReason) => (error: unknown) =>
  error instanceof CommitRejectedError && error.reason === reason && error.code === 'COMMIT_REJECTED';

const pending = (repo: string, ref: string): boolean => existsSync(join(repo, '.git', ref));

/** HEAD, index and MERGE state are what they were before the attempt. */
function assertUntouched(repo: string, head: string, status: string): void {
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(repo, 'status', '--porcelain'), status);
  assert.equal(pending(repo, 'MERGE_HEAD'), false);
  assert.equal(pending(repo, 'CHERRY_PICK_HEAD'), false);
}

async function committedWork(fixture: Fixture, slug: string, files: readonly string[]) {
  const lease = await fixture.lease(slug);
  for (const file of files) {
    write(lease.worktreePath, file, `${file}\n`);
    git(lease.worktreePath, 'add', file);
    git(lease.worktreePath, 'commit', '-q', '-m', `feat: add ${file}`);
  }
  return lease;
}

test('merge and snapshot commits carry the repository identity and a participant trailer', () =>
  withFixture({}, async (fixture) => {
    const lease = await fixture.lease('trailer');
    write(lease.worktreePath, 'a.txt', 'a\n');
    const result = await fixture.service.workspace.integrate(lease, { strategy: 'merge' });
    assert.equal(result.status, 'integrated');
    // The wording git itself uses, so message-checking hooks let it through.
    assert.equal(git(fixture.repo, 'log', '-1', '--format=%s'), `Merge branch '${lease.branch}'`);
    for (const ref of ['HEAD', 'HEAD^2']) {
      assert.equal(
        git(fixture.repo, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', ref),
        'Test User <test@example.com>|Test User <test@example.com>',
      );
      assert.equal(
        git(fixture.repo, 'log', '-1', '--format=%(trailers:key=Co-Authored-By,valueonly)', ref),
        'agent <p_trailer@dirijen.invalid>',
      );
    }
  }));

test('cherry-pick keeps authorship and adds the trailer', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'picker', ['one.txt', 'two.txt']);
    await fixture.service.workspace.integrate(lease, { strategy: 'cherry-pick' });
    assert.equal(git(fixture.repo, 'log', '-2', '--format=%s'), 'feat: add two.txt\nfeat: add one.txt');
    assert.match(git(fixture.repo, 'log', '-1', '--format=%B'), /Co-Authored-By: agent <p_picker@/);
  }));

for (const strategy of ['merge', 'cherry-pick'] as const) {
  test(`a rejecting pre-commit hook undoes a ${strategy} and keeps unrelated local edits`, () =>
    withFixture({}, async (fixture) => {
      const lease = await committedWork(fixture, 'gated', ['one.txt', 'two.txt']);
      // Passes the first commit of a cherry-pick, then refuses, leaving a stray edit.
      writeScript(
        fixture.repo,
        '.git/hooks/pre-commit',
        'if git diff --cached --name-only | grep -q two.txt; then echo "two is not allowed" >&2; echo stray >> two.txt; exit 1; fi',
      );
      write(fixture.repo, 'README.md', '# Local edit\n');
      const head = git(fixture.repo, 'rev-parse', 'HEAD');
      const status = git(fixture.repo, 'status', '--porcelain');

      await assert.rejects(
        fixture.service.workspace.integrate(lease, { strategy }),
        (error: unknown) => rejectedFor('hook_failed')(error) && /two is not allowed/.test(String(error)),
      );
      assertUntouched(fixture.repo, head, status);
      assert.equal(readFileSync(join(fixture.repo, 'README.md'), 'utf8'), '# Local edit\n');
      assert.equal(existsSync(join(fixture.repo, 'two.txt')), false);
      assert.equal(existsSync(lease.worktreePath), true);
    }));
}

test('the operator opt-out skips hooks', () =>
  withFixture({ workspaceConfig: { integrationHooks: false } }, async (fixture) => {
    const lease = await committedWork(fixture, 'opted-out', ['one.txt']);
    writeScript(fixture.repo, '.git/hooks/pre-commit', 'exit 1');
    const result = await fixture.service.workspace.integrate(lease, { strategy: 'merge' });
    assert.equal(result.status, 'integrated');
  }));

/** Stands in for gpg: git only needs the status line and an armored block. */
const FAKE_GPG =
  'cat >/dev/null; echo "[GNUPG:] SIG_CREATED D" >&2; printf -- "-----BEGIN PGP SIGNATURE-----\\nfake\\n-----END PGP SIGNATURE-----\\n"';

test('commit.gpgSign is respected', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'signed', ['one.txt']);
    git(fixture.repo, 'config', 'gpg.program', writeScript(fixture.dir, 'gpg', FAKE_GPG));
    git(fixture.repo, 'config', 'commit.gpgsign', 'true');
    await fixture.service.workspace.integrate(lease, { strategy: 'merge' });
    assert.match(git(fixture.repo, 'cat-file', 'commit', 'HEAD'), /^gpgsig /m);
  }));

test('a signing failure is typed and leaves nothing half applied', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'unsigned', ['one.txt']);
    git(fixture.repo, 'config', 'gpg.program', 'false');
    git(fixture.repo, 'config', 'commit.gpgsign', 'true');
    const head = git(fixture.repo, 'rev-parse', 'HEAD');
    await assert.rejects(
      fixture.service.workspace.integrate(lease, { strategy: 'merge' }),
      rejectedFor('signing_failed'),
    );
    assertUntouched(fixture.repo, head, '');
  }));

test('a missing identity is refused before anything changes', () => {
  // No global, system or auto-detected identity can leak in from the machine.
  const isolated = createCliGitRunner({
    env: () => ({
      PATH: process.env['PATH'],
      HOME: '/nonexistent',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    }),
  });
  return withFixture({ git: isolated }, async (fixture) => {
    const lease = await fixture.lease('anonymous');
    write(lease.worktreePath, 'a.txt', 'a\n');
    git(fixture.repo, 'config', '--unset', 'user.name');
    git(fixture.repo, 'config', '--unset', 'user.email');
    const head = git(fixture.repo, 'rev-parse', 'HEAD');
    await assert.rejects(
      fixture.service.workspace.integrate(lease, { strategy: 'merge' }),
      rejectedFor('identity_missing'),
    );
    assertUntouched(fixture.repo, head, '');
    assert.equal(git(lease.worktreePath, 'status', '--porcelain'), '?? a.txt');
  });
});

test('hooks the change rewrites are never executed', () =>
  withFixture({}, async (fixture) => {
    const marker = join(fixture.dir, 'ran');
    writeScript(fixture.repo, '.githooks/pre-commit', 'exit 0');
    git(fixture.repo, 'add', '-A');
    git(fixture.repo, 'commit', '-q', '-m', 'chore: tracked hooks');
    git(fixture.repo, 'config', 'core.hooksPath', '.githooks');
    const lease = await fixture.lease('tamper');
    writeScript(lease.worktreePath, '.githooks/pre-commit', `touch "${marker}"`);
    writeScript(lease.worktreePath, '.githooks/post-checkout', `touch "${marker}"`);
    const head = git(fixture.repo, 'rev-parse', 'HEAD');

    await assert.rejects(
      fixture.service.workspace.integrate(lease, { strategy: 'merge' }),
      rejectedFor('hooks_modified'),
    );
    assertUntouched(fixture.repo, head, '');
    // Stacking checks the participant's commits out again; its post-checkout must not fire.
    await fixture.lease('stacked', { fromParticipantId: 'p_tamper' });
    assert.equal(existsSync(marker), false);
  }));

test('staged changes in the root are a conflict, not something to overwrite', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'staged', ['one.txt']);
    write(fixture.repo, 'mine.txt', 'mine\n');
    git(fixture.repo, 'add', 'mine.txt');
    const head = git(fixture.repo, 'rev-parse', 'HEAD');
    const result = await fixture.service.workspace.integrate(lease, { strategy: 'merge' });
    assert.equal(result.status, 'conflict');
    assertUntouched(fixture.repo, head, 'A  mine.txt');
  }));

test('a kept cherry-pick conflict is left to git to continue', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'clash', ['one.txt', 'clash.txt', 'three.txt']);
    write(fixture.repo, 'clash.txt', 'main version\n');
    git(fixture.repo, 'add', 'clash.txt');
    git(fixture.repo, 'commit', '-q', '-m', 'main clash');
    const result = await fixture.service.workspace.integrate(lease, {
      strategy: 'cherry-pick',
      keepConflict: true,
    });
    assert.equal(result.status, 'conflict');
    assert.equal(pending(fixture.repo, 'CHERRY_PICK_HEAD'), true);
    write(fixture.repo, 'clash.txt', 'resolved\n');
    git(fixture.repo, 'add', 'clash.txt');
    git(fixture.repo, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    assert.equal(existsSync(join(fixture.repo, 'three.txt')), true);
  }));

test('a conflict partway through a cherry-pick undoes the earlier picks', () =>
  withFixture({}, async (fixture) => {
    const lease = await committedWork(fixture, 'partway', ['one.txt', 'clash.txt']);
    write(fixture.repo, 'clash.txt', 'main version\n');
    git(fixture.repo, 'add', 'clash.txt');
    git(fixture.repo, 'commit', '-q', '-m', 'main clash');
    const head = git(fixture.repo, 'rev-parse', 'HEAD');
    // A hook that edits an integrated file without staging it must not block the way back.
    writeScript(fixture.repo, '.git/hooks/post-commit', 'echo noise >> one.txt');
    const result = await fixture.service.workspace.integrate(lease, { strategy: 'cherry-pick' });
    assert.equal(result.status, 'conflict');
    assertUntouched(fixture.repo, head, '');
  }));

test('a hook that outlasts the deadline is stopped and leaves nothing half applied', () =>
  withFixture({ workspaceConfig: { commitTimeoutMs: 500 } }, async (fixture) => {
    const lease = await committedWork(fixture, 'slow', ['one.txt']);
    writeScript(fixture.repo, '.git/hooks/pre-commit', 'sleep 20');
    const head = git(fixture.repo, 'rev-parse', 'HEAD');
    await assert.rejects(
      fixture.service.workspace.integrate(lease, { strategy: 'merge' }),
      (error: unknown) => rejectedFor('hook_failed')(error) && /timed out/.test(String(error)),
    );
    assertUntouched(fixture.repo, head, '');
  }));

test('the hook guard follows a relatively spelled hooks path', () =>
  withFixture({}, async (fixture) => {
    writeScript(fixture.repo, 'tools/hooks/pre-commit', 'exit 0');
    git(fixture.repo, 'add', '-A');
    git(fixture.repo, 'commit', '-q', '-m', 'chore: nested hooks');
    git(fixture.repo, 'config', 'core.hooksPath', './tools/hooks/');
    const lease = await fixture.lease('nested');
    writeScript(lease.worktreePath, 'tools/hooks/pre-commit', 'exit 0 # edited');
    await assert.rejects(
      fixture.service.workspace.integrate(lease, { strategy: 'merge' }),
      rejectedFor('hooks_modified'),
    );
  }));

test('relativeTo normalizes mixed slashes and Windows drive-letter casing', () => {
  assert.equal(relativeTo('C:\\Users\\runner\\repo', 'C:/Users/runner/repo/.githooks'), '.githooks');
  assert.equal(
    relativeTo('c:\\Users\\runner\\repo\\', 'C:\\Users\\runner\\repo\\tools\\hooks\\'),
    'tools/hooks',
  );
  assert.equal(relativeTo('C:\\Users\\runner\\repo', 'C:/Users/runner/repo'), '');
  assert.equal(relativeTo('C:\\Users\\runner\\repo', 'C:\\Users\\runner\\repo2\\.githooks'), null);
  assert.equal(relativeTo('/workspace/repo', '/workspace/Repo/.githooks'), null);
  assert.equal(relativeTo('/workspace/repo', '/workspace/repo/.githooks/'), '.githooks');
});
