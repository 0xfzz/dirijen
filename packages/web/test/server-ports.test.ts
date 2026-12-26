/**
 * Port/injection coverage for the Phase 2 server refactor: per-host built-in
 * tool registry, injected filesystem/module-resolver/git/worktree ports,
 * SQLite-authoritative attachment metadata, and harness manager invalidation.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileStat, FileSystem } from '@dirijen/platform/fs';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { createIntegrationRegistry } from '../src/server/builtin-tools.ts';
import { type AttachmentRecordRepository, createAttachmentStore } from '../src/server/files/attachments.ts';
import { createGitPanelReader } from '../src/server/git/git-panel.ts';
import type { GitExecResult, GitRunner } from '../src/server/git/git-runner.ts';
import { createGitWorktree } from '../src/server/git/git-worktree.ts';
import { packageRootOf } from '../src/server/harnesses/installer.ts';
import { createAdapterHarnessManager } from '../src/server/harnesses/manager.ts';
import { createSqliteHarnessStore } from '../src/server/harnesses/store.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import type { ModuleResolver } from '../src/server/module-resolver.ts';
import { createNativeSearchCache, searchNativeSessions } from '../src/server/routes/native-session-search.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createStaticFetch } from '../src/server/static.ts';

const fileStat = (overrides: Partial<Record<string, unknown>> = {}): FileStat =>
  ({
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    size: 0,
    mtimeMs: 0,
    ...overrides,
  }) as unknown as FileStat;

function fakeFs(overrides: Partial<FileSystem> = {}): FileSystem {
  return {
    readFile: async () => {
      throw new Error('ENOENT');
    },
    writeFile: async () => {},
    appendFile: async () => {},
    readdir: async () => [],
    stat: async () => {
      throw new Error('ENOENT');
    },
    lstat: async () => {
      throw new Error('ENOENT');
    },
    realpath: async (path: string) => path,
    mkdir: async () => {},
    mkdtemp: async () => '/tmp/fake-mkdtemp',
    rename: async () => {},
    cp: async () => {},
    rm: async () => {},
    unlink: async () => {},
    open: async () => {
      throw new Error('not implemented');
    },
    chmod: async () => {},
    access: async () => {},
    existsSync: () => {
      throw new Error('sync existsSync must not be used');
    },
    readFileSync: () => {
      throw new Error('sync readFileSync must not be used');
    },
    ...overrides,
  } as unknown as FileSystem;
}

const okExec = (stdout = ''): GitExecResult => ({
  ok: true,
  exitCode: 0,
  stdout,
  stderr: '',
  truncated: false,
});

function testContributions() {
  const skill = (id: string, name: string, dir: string) => ({
    id,
    kind: 'skill' as const,
    name,
    title: name,
    description: `Custom ${name}`,
    async load(ctx: { readonly skillsDir: string | null; readonly fs: FileSystem }) {
      if (ctx.skillsDir === null) throw new Error('custom skill unavailable');
      try {
        const content = await ctx.fs.readFile(`${ctx.skillsDir}/${dir}/SKILL.md`, 'utf8');
        return { skill: { content } };
      } catch {
        throw new Error('custom skill unavailable');
      }
    },
  });
  const mcp = {
    id: 'test-recall-mcp',
    kind: 'mcp' as const,
    name: 'dirijen-recall',
    title: 'Recall MCP server',
    description: 'Custom recall MCP server',
    async load({ bin }: { readonly bin: string }) {
      return {
        mcp: { name: 'dirijen-recall', transport: 'stdio' as const, command: bin, args: ['recall', 'mcp'] },
      };
    },
  };
  return [
    skill('test-recall-skill', 'dirijen-recall', 'dirijen-recall'),
    skill('test-agent-skill', 'dirijen-agent', 'dirijen-agent'),
    mcp,
  ];
}

test('IntegrationRegistry captures host config per host, coalesces cache, and supports plugin registration/invalidation', async () => {
  assert.equal(createIntegrationRegistry({ env: { DIRIJEN_BIN: '/bin/default' }, fs: fakeFs() }).size, 0);
  assert.deepEqual(
    await createIntegrationRegistry({ env: { DIRIJEN_BIN: '/bin/default' }, fs: fakeFs() }).targets(),
    [],
  );
  const files: Record<string, string> = {
    '/skills-a/dirijen-recall/SKILL.md': 'recall A',
    '/skills-a/dirijen-agent/SKILL.md': 'agent A',
    '/skills-b/dirijen-recall/SKILL.md': 'recall B',
    '/skills-b/dirijen-agent/SKILL.md': 'agent B',
  };
  let readsA = 0;
  let readsB = 0;
  const fsA = fakeFs({
    readFile: (async (path: string) => {
      readsA += 1;
      const value = files[path];
      if (value === undefined) throw new Error('ENOENT');
      return value;
    }) as unknown as FileSystem['readFile'],
  });
  const fsB = fakeFs({
    readFile: (async (path: string) => {
      readsB += 1;
      const value = files[path];
      if (value === undefined) throw new Error('ENOENT');
      return value;
    }) as unknown as FileSystem['readFile'],
  });

  const registryA = createIntegrationRegistry({
    skillsDir: '/skills-a',
    env: { DIRIJEN_BIN: '/bin/a' },
    fs: fsA,
    now: () => 0,
    contributions: testContributions(),
  });
  const registryB = createIntegrationRegistry({
    skillsDir: '/skills-b',
    env: { DIRIJEN_BIN: '/bin/b' },
    fs: fsB,
    now: () => 0,
    contributions: testContributions(),
  });

  const [a1, a2] = await Promise.all([registryA.targets(), registryA.targets()]);
  assert.equal(a1, a2, 'concurrent calls share the per-host cached promise');
  assert.equal(readsA, 2, 'one load reads both skill files once');
  assert.equal(a1.find((t) => t.id === 'test-recall-skill')?.skill?.content, 'recall A');
  assert.equal(a1.find((t) => t.id === 'test-recall-mcp')?.mcp?.command, '/bin/a');
  assert.equal(readsB, 0, 'loading host A never touches host B state');

  const bTargets = await registryB.targets();
  assert.equal(readsB, 2);
  assert.equal(bTargets.find((t) => t.id === 'test-recall-skill')?.skill?.content, 'recall B');
  assert.equal(bTargets.find((t) => t.id === 'test-recall-mcp')?.mcp?.command, '/bin/b');

  // Explicit invalidation re-reads host config/resources on the next call.
  files['/skills-a/dirijen-recall/SKILL.md'] = 'recall A2';
  registryA.invalidate();
  const refreshed = await registryA.targets();
  assert.equal(refreshed.find((t) => t.id === 'test-recall-skill')?.skill?.content, 'recall A2');
  assert.ok(readsA > 2);

  // Plugin registration seam: visible on that host, cache invalidated, removed on dispose.
  let disposeReads = 0;
  const dispose = registryA.register({
    id: 'plugin-tool',
    kind: 'mcp',
    name: 'plugin-tool',
    title: 'Plugin tool',
    description: 'Contributed by a plugin',
    async load({ bin }) {
      disposeReads += 1;
      return { mcp: { name: 'plugin-tool', transport: 'stdio', command: bin, args: ['plugin'] } };
    },
  });
  const withPlugin = await registryA.targets();
  assert.equal(withPlugin.find((t) => t.id === 'plugin-tool')?.mcp?.command, '/bin/a');
  assert.equal(disposeReads, 1);
  assert.equal(
    (await registryB.targets()).some((t) => t.id === 'plugin-tool'),
    false,
  );
  dispose();
  dispose();
  const withoutPlugin = await registryA.targets();
  assert.equal(
    withoutPlugin.some((t) => t.id === 'plugin-tool'),
    false,
  );

  assert.throws(
    () =>
      registryA.register({
        id: 'test-recall-skill',
        kind: 'skill',
        name: 'dup',
        title: 'Dup',
        description: 'dup',
        async load() {
          return {};
        },
      }),
    /already registered/,
  );
  assert.equal(registryA.size, 3);

  // Failed loads are not cached; the next call retries.
  let failReads = true;
  const flakyFs = fakeFs({
    readFile: (async (path: string) => {
      if (failReads) throw new Error('transient');
      const value = files[path.replace('/skills-a', '/skills-flaky')] ?? files[path];
      if (value === undefined) throw new Error('ENOENT');
      return value;
    }) as unknown as FileSystem['readFile'],
  });
  const flaky = createIntegrationRegistry({
    skillsDir: '/skills-a',
    env: { DIRIJEN_BIN: '/bin/flaky' },
    fs: flakyFs,
    contributions: testContributions(),
  });
  await assert.rejects(() => flaky.targets(), /custom skill unavailable/);
  failReads = false;
  const recovered = await flaky.targets();
  assert.ok(recovered.some((t) => t.id === 'test-recall-skill'));
});

test('createStaticFetch serves through an injected filesystem port', async () => {
  const statCalls: string[] = [];
  const readCalls: string[] = [];
  const fs = fakeFs({
    stat: async (path) => {
      statCalls.push(path);
      if (path === '/root/app.js') {
        return fileStat({ isFile: () => true, isDirectory: () => false, size: 5, mtimeMs: 1 });
      }
      throw new Error('ENOENT');
    },
    readFile: (async (path: string) => {
      readCalls.push(path);
      return Buffer.from('hello');
    }) as unknown as FileSystem['readFile'],
  });
  const serve = createStaticFetch('/root', { fs, bun: null });
  const res = await serve(new Request('http://localhost/app.js'), '/app.js');
  assert.ok(res !== null);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hello');
  assert.deepEqual(statCalls, ['/root/app.js']);
  assert.deepEqual(readCalls, ['/root/app.js']);
});

test('git panel reader injects fs realpath port for blob containment and context resolution', async () => {
  const realpathCalls: string[] = [];
  const fs = fakeFs({
    realpath: async (path) => {
      realpathCalls.push(path);
      if (path.endsWith('/escape')) return '/outside/escape';
      if (path === '/repo/top') return '/real/repo';
      return path;
    },
  });
  const execCalls: Array<readonly string[]> = [];
  const runner: GitRunner = {
    async exec(_cwd, args) {
      execCalls.push(args);
      if (args.includes('status')) {
        return okExec('# branch.oid abcdef123456\0# branch.head main\0');
      }
      if (args.includes('rev-parse')) {
        return okExec('/repo/top\n.git\n.git\n');
      }
      return okExec('blob-body');
    },
  };
  const reader = createGitPanelReader({ runner, fs, now: () => 0 });

  const context = await reader.context('/repo');
  assert.equal(context.isGitRepo, true);
  assert.equal(context.repoRoot, '/real/repo');
  assert.ok(realpathCalls.includes('/repo'));
  assert.ok(realpathCalls.includes('/repo/top'));

  const safe = await reader.blob('/repo', 'old', 'src/a.ts', {
    sessionId: 's1',
    mode: 'uncommitted',
  });
  assert.equal(safe.state, 'ok');
  const escaped = await reader.blob('/repo', 'old', 'escape', {
    sessionId: 's1',
    mode: 'uncommitted',
  });
  assert.equal(escaped.state, 'error');
  assert.equal(escaped.state === 'error' ? escaped.code : undefined, 'unsafe-path');
  assert.ok(realpathCalls.includes('/repo/escape'));
  assert.ok(execCalls.some((args) => args.includes('show')));
});

test('createGitWorktree uses injected async fs stat and runner instead of sync existsSync', async () => {
  const statCalls: string[] = [];
  const fs = fakeFs({
    stat: async (path) => {
      statCalls.push(path);
      if (path === '/tmp/repo--feat-1' || path === '/tmp/repo--feat-1-2') {
        return fileStat({ isFile: () => false, isDirectory: () => true });
      }
      throw new Error('ENOENT');
    },
  });
  const execCalls: Array<readonly string[]> = [];
  const runner: GitRunner = {
    async exec(_cwd, args) {
      execCalls.push(args);
      if (args.includes('list')) {
        return okExec('worktree /tmp/repo\nbranch refs/heads/main\n');
      }
      return okExec('');
    },
  };
  const created = await createGitWorktree('/tmp/repo', { branch: 'feat-1' }, async () => [], { fs, runner });
  assert.equal(created.cwd, '/tmp/repo--feat-1-3');
  assert.ok(statCalls.includes('/tmp/repo--feat-1'));
  assert.ok(statCalls.includes('/tmp/repo--feat-1-2'));
  assert.ok(statCalls.includes('/tmp/repo--feat-1-3'));
  assert.ok(
    execCalls.some(
      (args) =>
        args.includes('add') &&
        args.includes('-b') &&
        args.includes('feat-1') &&
        args.includes('/tmp/repo--feat-1-3'),
    ),
  );
});

test('packageRootOf resolves via injected module resolver and unbounded injected fs walk', async () => {
  const deepPackageRoot = '/workspace/deep-package';
  const entry = `${deepPackageRoot}/${Array.from({ length: 16 }, (_, i) => `nested${i}`).join('/')}/dist/index.js`;
  const statCalls: string[] = [];
  const fs = fakeFs({
    stat: async (path) => {
      statCalls.push(path);
      if (path === `${deepPackageRoot}/package.json`) {
        return fileStat({ isFile: () => true, isDirectory: () => false });
      }
      throw new Error('ENOENT');
    },
  });
  const resolverCalls: Array<{ specifier: string; fromDir: string }> = [];
  const resolver: ModuleResolver = {
    async resolveEntry(specifier, fromDir) {
      resolverCalls.push({ specifier, fromDir });
      return specifier === 'deep-pkg' ? entry : null;
    },
  };
  assert.equal(await packageRootOf('deep-pkg', '/workspace/cwd', fs, resolver), deepPackageRoot);
  assert.deepEqual(resolverCalls, [{ specifier: 'deep-pkg', fromDir: '/workspace/cwd' }]);
  assert.ok(statCalls.length > 12, 'walk is not capped at the old 12-directory limit');
  assert.equal(await packageRootOf('missing-pkg', '/workspace/cwd', fs, resolver), null);
});

test('attachment store treats SQLite as sole metadata authority and cleans up failed stage writes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'web-attachment-authority-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  const db = await openWebDatabase(stateDir);
  const store = await createAttachmentStore(stateDir, db, undefined, {
    now: () => 1_000,
    randomUUID: () => '11111111-1111-4111-8111-111111111111',
  });
  try {
    const staged = await store.stage({
      data: new TextEncoder().encode('hello'),
      name: 'note.txt',
      mediaType: 'text/plain',
    });
    assert.equal(staged.id, 'att_11111111-1111-4111-8111-111111111111');

    // External SQLite edits are observed immediately (no in-memory mirror).
    db.db.prepare('UPDATE attachments SET name = ? WHERE id = ?').run('renamed.txt', staged.id);
    const read = await store.read(staged.id);
    assert.equal(read.record.name, 'renamed.txt');
    assert.equal(new TextDecoder().decode(read.bytes), 'hello');

    db.db.prepare('DELETE FROM attachments WHERE id = ?').run(staged.id);
    await assert.rejects(() => store.read(staged.id), /no attachment/);
  } finally {
    await store.dispose();
    await db.close();
  }

  const failStateDir = join(dir, 'failing-state');
  const failDb = await openWebDatabase(failStateDir);
  let putAttempts = 0;
  const failingRepository: AttachmentRecordRepository = {
    get: () => undefined,
    list: () => [],
    put() {
      putAttempts += 1;
      throw new Error('sqlite write failed');
    },
    delete: () => {},
  };
  const failingStore = await createAttachmentStore(failStateDir, failDb, undefined, {
    repository: failingRepository,
    randomUUID: () => '22222222-2222-4222-8222-222222222222',
  });
  try {
    await assert.rejects(
      () =>
        failingStore.stage({
          data: new TextEncoder().encode('data'),
          name: 'orphan.txt',
          mediaType: 'text/plain',
        }),
      /sqlite write failed/,
    );
    assert.equal(putAttempts, 1);
    const leftovers = (await readdir(join(failStateDir, 'attachments'))).filter((name) =>
      name.startsWith('att_'),
    );
    assert.deepEqual(leftovers, [], 'disk file is removed when metadata persistence fails');
  } finally {
    await failingStore.dispose();
    await failDb.close();
  }
});

test('native search cache uses injected clock and exposes per-adapter invalidation', async () => {
  let now = 0;
  let listCalls = 0;
  const dirijen = {
    adapters: {
      list: async () => [{ id: 'a1', session: { importable: true }, capabilities: { resume: true } }],
      listNative: async () => {
        listCalls += 1;
        return [
          {
            nativeId: `n${listCalls}`,
            title: 'hello',
            cwd: '/workspace',
            updatedAt: 1,
          },
        ];
      },
    },
    sessions: { list: async () => [] },
  } as never;
  const cache = createNativeSearchCache(undefined, { now: () => now, ttlMs: 100 });
  const first = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  const second = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  assert.equal(listCalls, 1);
  assert.deepEqual(second, first);
  now = 100;
  const expired = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  assert.equal(listCalls, 2);
  assert.equal(expired[0]?.nativeId, 'n2');
  cache.invalidateAdapter('a1');
  const invalidated = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  assert.equal(listCalls, 3);
  assert.equal(invalidated[0]?.nativeId, 'n3');
});

test('harness manager fires adapter-change invalidation and refreshes snapshots from SQLite', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'web-harness-authority-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const harnessDir = join(root, 'adapters', 'demo-harness');
  await mkdir(harnessDir, { recursive: true });
  await writeFile(
    join(harnessDir, 'dirijen.adapter.json'),
    JSON.stringify({
      id: 'demo-harness',
      displayName: 'Demo Harness',
      contractVersion: CONTRACT_VERSION,
      entry: './index.mjs',
    }),
  );
  await writeFile(
    join(harnessDir, 'index.mjs'),
    `export default {
      id: 'demo-harness',
      name: 'Demo Harness',
      contract: ${CONTRACT_VERSION},
      tier: 'T1',
      capabilities: { streaming: true, resume: false, mcp: false, images: false },
      auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
      attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
      onNoAnswer: 'deny',
      async probe() { return { installed: true }; },
      async *run() {},
    };`,
  );

  const db = await openWebDatabase(join(root, 'db'));
  const dirijen = await createDirijen({ stateDir: join(root, 'core'), adapters: [] });
  const changed: Array<string | undefined> = [];
  const manager = await createAdapterHarnessManager({
    dirijen,
    db: db.db,
    sources: [{ type: 'builtin', dir: join(root, 'adapters') }],
    cwd: root,
    noDefaultAdapters: true,
    logBuffer: new LogBuffer(),
    hooks: createServerHookPipeline(),
    now: () => 123,
    onAdaptersChanged: (id) => changed.push(id),
  });
  try {
    await manager.start();
    assert.ok(changed.includes('demo-harness'));
    const initial = await manager.get('demo-harness');
    assert.equal(initial.status, 'active');
    assert.equal(initial.enabled, true);

    const store = createSqliteHarnessStore(db.db);
    const stored = store.load('demo-harness');
    assert.ok(stored !== undefined);
    store.save({
      ...stored,
      enabled: false,
      lastError: 'external sqlite edit',
      updatedAt: 999,
    });
    const refreshed = await manager.get('demo-harness');
    assert.equal(refreshed.enabled, false);
    assert.equal(refreshed.error, 'external sqlite edit');
    assert.equal(refreshed.status, 'error');
  } finally {
    await manager.dispose();
    await dirijen.close();
    await db.close();
  }
});
