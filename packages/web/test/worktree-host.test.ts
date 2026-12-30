/**
 * Host side of worktrees: the operator flags are argv only, `--trust-local-code`
 * pins the repository config as it is at startup, and the panel's own worktree
 * changes respect the repository lock.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRepositoryLock } from '@dirijen/coordination';
import { startServer } from '../server.ts';
import { createGitWorktree, inspectGitWorktrees } from '../src/server/git/git-worktree.ts';
import { HttpError } from '../src/server/http.ts';
import { resolveCliStartOptions } from '../src/server/server-cli.ts';

test('the hook opt-out comes from argv only, never from the environment', () => {
  const deps = { webRoot: '/workspace', paths: { resolve: (...p: string[]) => join(...p) } } as never;
  const env = { DIRIJEN_WEB_SKIP_INTEGRATION_HOOKS: '1', DIRIJEN_SKIP_INTEGRATION_HOOKS: '1' };
  assert.equal(resolveCliStartOptions([], deps, env, '/workspace').skipIntegrationHooks, undefined);
  assert.equal(
    resolveCliStartOptions(['--skip-integration-hooks'], deps, env, '/workspace').skipIntegrationHooks,
    true,
  );
});

test('the startup repository config is pinned only with --trust-local-code', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-worktree-approval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'repo');
  await mkdir(join(cwd, '.dirijen'), { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  await writeFile(join(cwd, '.dirijen', 'worktree.json'), '{"setup":"true"}');
  const store = join(dir, 'home', '.dirijen', 'code-trust.json');

  const boot = async (trustLocalCode: boolean): Promise<string[]> => {
    const server = await startServer({
      port: 0,
      quiet: true,
      noAuth: true,
      cwd,
      homeDir: join(dir, 'home'),
      stateDir: join(dir, 'state'),
      wrappers: { adapters: [], adapterSpecs: [] },
      pluginSources: [],
      trustLocalCode,
    });
    await server.close();
    const pins = await readFile(store, 'utf8').catch(() => '{}');
    return Object.keys(JSON.parse(pins) as Record<string, string>);
  };

  assert.deepEqual(await boot(false), []);
  const pinned = await boot(true);
  assert.equal(pinned.length, 1);
  assert.match(pinned[0] ?? '', /[\\/]repo[\\/]\.dirijen\/worktree\.json$/);
});

test('the panel does not add a worktree while another process holds the repository', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-panel-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=T',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  ]);
  await writeFile(join(repo, '.git', 'dirijen.lock'), JSON.stringify({ pid: process.pid, token: 'other' }));
  await assert.rejects(
    createGitWorktree(repo, { branch: 'side' }, inspectGitWorktrees, {
      lock: createRepositoryLock({ waitMs: 100 }),
    }),
    (error: unknown) => error instanceof HttpError && error.status === 409 && /locked/.test(error.message),
  );
});
