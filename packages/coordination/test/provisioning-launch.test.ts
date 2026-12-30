/**
 * The lease port reaches the participant's session, and keeps reaching later launches.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApprovalPins } from '@dirijen/platform';
import { approveWorktreeConfig } from '../src/index.ts';
import { git, write } from './git-fixture.ts';
import { withWorld } from './world.ts';

test('an isolated participant launches with its lease port, over any caller PORT', () => {
  let storePath = '';
  const pins = () => createApprovalPins({ storePath });
  const approvals = {
    verdict: (key: string, digest: string) => pins().verdict(key, digest),
    approve: (key: string, digest: string) => pins().approve(key, digest),
  };
  return withWorld({ service: { approvals } }, async (world) => {
    storePath = join(world.dir, 'code-trust.json');
    git(world.dir, 'init', '-q', '-b', 'main');
    git(world.dir, 'config', 'user.name', 'Test User');
    git(world.dir, 'config', 'user.email', 'test@example.com');
    git(world.dir, 'config', 'commit.gpgsign', 'false');
    write(world.dir, '.gitignore', 'state/\ncode-trust.json\n');
    write(world.dir, '.dirijen/worktree.json', '{"port":{"base":4100}}');
    git(world.dir, 'add', '-A');
    git(world.dir, 'commit', '-q', '-m', 'init');
    await approveWorktreeConfig(world.dir, approvals);

    const participant = await world.spawn('ok', { workspaceMode: 'isolated', env: { PORT: '1' } });
    assert.equal(participant.workspace?.port, 4110);
    assert.ok(participant.sessionId !== null);
    assert.equal(world.service.launchOverrideForSession(participant.sessionId)?.env['PORT'], '4110');

    await world.restart();
    assert.equal(world.service.launchOverrideForSession(participant.sessionId)?.env['PORT'], '4110');
  });
});
