/**
 * Runs the service against a real repository, a local bare remote, and a fake
 * `gh`. Nothing here can reach GitHub: `gh` is replaced by an absolute path, and
 * the repository forbids https transport.
 */

import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin, lintPluginUi } from '@dirijen/web-sdk/dev';
import type { PluginHostPorts, PluginServerContext } from '@dirijen/web-sdk/server';
import * as fc from 'fast-check';
import { createCommandRunner } from '../src/command.ts';
import {
  decodeCheck,
  parseRemoteUrl,
  redactCredentials,
  repositoryId,
  selectPullRequest,
} from '../src/github.ts';
import { onStart } from '../src/server.ts';
import { createPullRequestService } from '../src/service.ts';
import { isSafeRef, type PullRequestDraft, type PullRequestSubmission } from '../src/shared.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

/** Logs every argv as one JSON line and answers from `gh.json` next to it. */
const FAKE_GH = `#!/usr/bin/env bun
const dir = import.meta.dir;
const args = process.argv.slice(2);
const answers = await Bun.file(dir + '/gh.json').json();
const log = Bun.file(dir + '/gh.log');
await Bun.write(log, ((await log.exists()) ? await log.text() : '') + JSON.stringify(args) + '\\n');
const key = args.slice(0, 2).join(' ');
if (key === 'auth status' && answers.signedOut) {
  console.error('You are not logged into any GitHub hosts.');
  process.exit(1);
}
if (key === 'repo view') console.log(JSON.stringify(answers.repositories[args[2]]));
if (key === 'pr list') console.log(JSON.stringify(answers.pullRequests ?? []));
if (key === 'pr create' && answers.createFails) {
  console.error('a pull request for branch "feature/login" already exists');
  process.exit(1);
}
if (key === 'pr create') console.log('https://github.com/example/repo/pull/7');
`;

interface Fixture {
  readonly repo: string;
  readonly bare: string;
  readonly ghCalls: () => Promise<string[][]>;
  readonly answer: (answers: Record<string, unknown>) => Promise<void>;
  readonly host: (gh?: string) => Pick<PluginHostPorts, 'process' | 'scheduler'>;
}

const REPOSITORY = { defaultBranchRef: { name: 'main' }, isFork: false, parent: null };

function hostPorts(ghPath: string): Pick<PluginHostPorts, 'process' | 'scheduler'> {
  const wrap = (child: ChildProcess) => ({
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    onStdout: (listener: (chunk: Uint8Array) => void) => {
      child.stdout?.on('data', listener);
      return () => {};
    },
    onStderr: (listener: (chunk: Uint8Array) => void) => {
      child.stderr?.on('data', listener);
      return () => {};
    },
    onExit: (listener: (code: number | null, signal: string | null) => void) => {
      child.once('close', listener);
      return () => {};
    },
    onError: (listener: (error: Error) => void) => {
      child.on('error', listener);
      return () => {};
    },
    kill: () => {
      child.kill('SIGKILL');
    },
  });
  return {
    process: {
      spawn: (command, args, options) => {
        assert.ok(command === 'git' || command === 'gh', `unexpected command ${command}`);
        return wrap(
          spawn(command === 'gh' ? ghPath : command, [...args], {
            cwd: options?.cwd,
            env: { ...process.env, ...options?.extraEnv },
            stdio: ['ignore', 'pipe', 'pipe'],
          }),
        );
      },
    },
    scheduler: {
      setTimeout: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return { cancel: () => clearTimeout(timer) };
      },
      setInterval: () => ({ cancel: () => {} }),
      sleep: async () => {},
    },
  };
}

async function fixture(t: TestContext): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-pr-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const repo = join(root, 'work');
  git(root, 'init', '-q', '--bare', bare);
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', join(root, 'no-hooks'));
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/example/repo.git');
  git(repo, 'config', `url.${bare}.pushInsteadOf`, 'https://github.com/example/repo.git');
  git(repo, 'config', 'protocol.https.allow', 'never');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repo, 'switch', '-q', '-c', 'feature/login');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'add login');

  const gh = join(root, 'gh');
  await writeFile(gh, FAKE_GH);
  await chmod(gh, 0o755);
  const answer: Fixture['answer'] = (answers) =>
    writeFile(
      join(root, 'gh.json'),
      JSON.stringify({ repositories: { 'github.com/example/repo': REPOSITORY }, ...answers }),
    );
  await answer({});
  return {
    repo,
    bare,
    answer,
    host: (path = gh) => hostPorts(path),
    ghCalls: async () => {
      const log = await readFile(join(root, 'gh.log'), 'utf8').catch(() => '');
      return log
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as string[]);
    },
  };
}

function serviceFor(fx: Fixture, gh?: string) {
  return createPullRequestService(createCommandRunner(fx.host(gh)));
}

async function draftOf(fx: Fixture): Promise<PullRequestDraft> {
  const draft = await serviceFor(fx).draft(fx.repo);
  assert.equal(draft.state, 'ok', JSON.stringify(draft));
  return draft as PullRequestDraft;
}

function submit(draft: PullRequestDraft, changes: Partial<PullRequestSubmission> = {}): PullRequestSubmission {
  const { repository, base, head, headSha, title, body } = draft;
  return { repository, base, head, headSha, title, body, ...changes };
}

function remoteBranches(fx: Fixture): string {
  return git(fx.bare, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads');
}

test('a draft describes the branch without creating or pushing anything', async (t) => {
  const fx = await fixture(t);
  const draft = await draftOf(fx);
  assert.deepEqual(draft, {
    state: 'ok',
    repository: 'github.com/example/repo',
    base: 'main',
    head: 'feature/login',
    headSha: git(fx.repo, 'rev-parse', 'HEAD'),
    title: 'add login',
    body: '- add login',
    remote: 'origin',
    branch: 'feature/login',
    uncommittedChanges: false,
  });
  assert.equal(remoteBranches(fx), '');
  assert.ok((await fx.ghCalls()).every((args) => args[0] !== 'pr'));
});

test('creating pushes the confirmed commit and passes every value as one argument', async (t) => {
  const fx = await fixture(t);
  const draft = await draftOf(fx);
  const title = '--web $(touch pwned) "quoted"';
  const body = 'line one\n`rm -rf`; --repo=other/repo';
  const outcome = await serviceFor(fx).create(fx.repo, submit(draft, { title, body }));
  assert.deepEqual(outcome, { state: 'ok', url: 'https://github.com/example/repo/pull/7' });
  assert.equal(remoteBranches(fx), `feature/login ${draft.headSha}`);
  assert.deepEqual((await fx.ghCalls()).at(-1), [
    'pr',
    'create',
    '--repo=github.com/example/repo',
    '--base=main',
    '--head=feature/login',
    `--title=${title}`,
    `--body=${body}`,
  ]);
});

test('nothing is pushed or created when the confirmation no longer matches', async (t) => {
  const fx = await fixture(t);
  const draft = await draftOf(fx);
  const service = serviceFor(fx);
  const reasons = async (changes: Partial<PullRequestSubmission>) => {
    const outcome = await service.create(fx.repo, submit(draft, changes));
    return outcome.state === 'ok' ? 'ok' : outcome.reason;
  };
  assert.equal(await reasons({ repository: 'github.com/other/repo' }), 'changed');
  assert.equal(await reasons({ head: 'other' }), 'changed');
  assert.equal(await reasons({ base: '--upload-pack=x' }), 'invalid');
  assert.equal(await reasons({ base: 'feature/login' }), 'same-branch');
  assert.equal(await reasons({ title: ' ' }), 'invalid');
  assert.equal(await reasons({ title: 'a\nb' }), 'invalid');
  assert.equal(await reasons({ body: 'x'.repeat(20_000) }), 'invalid');
  git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'more work after the review');
  assert.equal(await reasons({}), 'changed');
  assert.equal(remoteBranches(fx), '');
  assert.ok((await fx.ghCalls()).every((args) => args[1] !== 'create'));
});

test('a gh failure after the push says that the branch was pushed', async (t) => {
  const fx = await fixture(t);
  const draft = await draftOf(fx);
  await fx.answer({ createFails: true });
  const outcome = await serviceFor(fx).create(fx.repo, submit(draft));
  assert.equal(outcome.state, 'unavailable');
  assert.match(outcome.state === 'unavailable' ? outcome.message : '', /was pushed to origin[\s\S]*already exists/);
  assert.equal(remoteBranches(fx), `feature/login ${draft.headSha}`);
});

test('missing or signed-out gh and unusable checkouts are reported plainly', async (t) => {
  const fx = await fixture(t);
  const missing = await serviceFor(fx, join(fx.repo, 'no-such-gh')).draft(fx.repo);
  assert.equal(missing.state === 'unavailable' && missing.reason, 'gh-missing');

  await fx.answer({ signedOut: true });
  const signedOut = await serviceFor(fx).checks(fx.repo);
  assert.equal(signedOut.state === 'unavailable' && signedOut.reason, 'gh-signed-out');
  assert.match(signedOut.state === 'unavailable' ? signedOut.message : '', /gh auth login/);
  await fx.answer({});

  git(fx.repo, 'switch', '-q', 'main');
  const onDefault = await serviceFor(fx).draft(fx.repo);
  assert.equal(onDefault.state === 'unavailable' && onDefault.reason, 'same-branch');

  git(fx.repo, 'switch', '-q', '--detach');
  const detached = await serviceFor(fx).draft(fx.repo);
  assert.equal(detached.state === 'unavailable' && detached.reason, 'detached-head');

  const outside = await serviceFor(fx).draft(tmpdir());
  assert.equal(outside.state === 'unavailable' && outside.reason, 'not-a-repository');
});

test('a fork opens the pull request on its parent with an owner-qualified head', async (t) => {
  const fx = await fixture(t);
  await fx.answer({
    repositories: {
      'github.com/example/repo': {
        ...REPOSITORY,
        isFork: true,
        parent: { name: 'repo', owner: { login: 'upstream' } },
      },
      'github.com/upstream/repo': { ...REPOSITORY, defaultBranchRef: { name: 'develop' } },
    },
  });
  const draft = await draftOf(fx);
  assert.equal(draft.repository, 'github.com/upstream/repo');
  assert.equal(draft.head, 'example:feature/login');
  assert.equal(draft.base, 'develop');
});

test('checks report the open pull request from this head owner', async (t) => {
  const fx = await fixture(t);
  const entry = (number: number, login: string, state: string) => ({
    number,
    url: `https://github.com/example/repo/pull/${number}`,
    title: 'add login',
    state,
    isDraft: false,
    baseRefName: 'main',
    headRepositoryOwner: { login },
    statusCheckRollup: [
      { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://ci.example.com/1' },
      { name: 'test', status: 'IN_PROGRESS', conclusion: '' },
      { context: 'legacy', state: 'ERROR', targetUrl: 'javascript:alert(1)' },
    ],
  });
  await fx.answer({
    pullRequests: [entry(1, 'someone-else', 'OPEN'), entry(2, 'Example', 'CLOSED'), entry(3, 'example', 'OPEN')],
  });
  const outcome = await serviceFor(fx).checks(fx.repo);
  assert.equal(outcome.state, 'ok');
  const found = outcome.state === 'ok' ? outcome.pullRequest : null;
  assert.equal(found?.number, 3);
  assert.deepEqual(found?.checks, [
    { name: 'build', state: 'passed', url: 'https://ci.example.com/1' },
    { name: 'test', state: 'pending' },
    { name: 'legacy', state: 'failed' },
  ]);
  assert.ok((await fx.ghCalls()).some((args) => args.includes('--head=feature/login')));
  assert.equal(selectPullRequest([], 'example'), null);
  assert.equal(decodeCheck(undefined).state, 'pending');
});

test('the plugin offers routes only: no agent tool or hook can open a pull request', async () => {
  const mounted: string[] = [];
  const forbidden = new Proxy(
    {},
    {
      get: (_target, key) => {
        throw new Error(`the plugin must not use ${String(key)}`);
      },
    },
  );
  onStart({
    host: hostPorts('unused'),
    wire: forbidden,
    agentTools: forbidden,
    hooks: forbidden,
    agentSession: forbidden,
    routes: { mount: (path: string) => mounted.push(path), use: () => assert.fail('no middleware') },
  } as unknown as PluginServerContext);
  assert.deepEqual(mounted, ['/api/plugins/pull-request']);
  const manifest = JSON.parse(await readFile(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8')) as {
    capabilities: string[];
  };
  assert.deepEqual(manifest.capabilities, ['ui:slots', 'wire:routes', 'host:process']);
});

test('ref names accepted here are never options and git agrees they are valid', async () => {
  const part = fc.oneof(
    fc.constantFrom('-', '.', '/', '..', '@{', '.lock', ' ', '~', '^', ':', '?', '*', '[', '\\', '\n', '@'),
    fc.string({ minLength: 1, maxLength: 4 }),
  );
  const name = fc.array(part, { minLength: 1, maxLength: 5 }).map((parts) => parts.join(''));
  await fc.assert(
    fc.property(name, (value) => {
      if (!isSafeRef(value)) return;
      assert.ok(!value.startsWith('-'));
      if (value.includes('\0') || !value.isWellFormed()) return;
      const res = spawnSync('git', ['check-ref-format', `refs/heads/${value}`]);
      assert.equal(res.status, 0, JSON.stringify(value));
    }),
    { numRuns: 300 },
  );
  for (const good of ['main', 'feature/login', 'v1.2', 'a@b']) assert.ok(isSafeRef(good), good);
  for (const bad of ['-x', '--all', 'a..b', 'a b', '', '@', 'a/', '/a', 'a.lock', 'x'.repeat(300)]) {
    assert.ok(!isSafeRef(bad), bad);
  }
});

test('remote URLs never yield a part that reads as an option, and credentials are redacted', async () => {
  await fc.assert(
    fc.property(fc.oneof(fc.string(), fc.webUrl()), (url) => {
      const ref = parseRemoteUrl(url);
      if (ref !== undefined) assert.ok(repositoryId(ref).split('/').every((part) => !part.startsWith('-')));
    }),
  );
  for (const url of [
    'https://github.com/example/repo.git',
    'https://token@github.com/example/repo',
    'ssh://git@github.com:22/example/repo.git',
    'git@github.com:example/repo.git',
  ]) {
    assert.deepEqual(parseRemoteUrl(url), { host: 'github.com', owner: 'example', name: 'repo' }, url);
  }
  for (const url of ['/srv/repo.git', 'C:/repos/x', 'https://github.com/-x/repo', 'git@-evil:a/b', '']) {
    assert.equal(parseRemoteUrl(url), undefined, url);
  }
  assert.equal(redactCredentials('fatal: https://u:s3cret@github.com/a/b'), 'fatal: https://github.com/a/b');
});

test('the plugin builds and passes the UI lint', async () => {
  const lint = lintPluginUi({ root: PLUGIN_ROOT });
  assert.equal(lint.ok, true, JSON.stringify(lint));
  const built = await buildPlugin({ root: PLUGIN_ROOT });
  assert.equal(built.ok, true, built.error);
});
