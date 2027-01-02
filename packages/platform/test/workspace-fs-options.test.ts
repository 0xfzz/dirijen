import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createNodeFileSystem, type FileEntry, type FileStat, type FileSystem } from '../src/fs.ts';
import type { GitExecOptions, GitRunner } from '../src/git.ts';
import {
  createWorkspaceFsService,
  DEFAULT_WORKSPACE_FS_LIMITS,
  DEFAULT_WORKSPACE_SKIP_DIRS,
  type WorkspaceFsOptions,
} from '../src/workspace-fs.ts';
import { posixKey, withPosixPaths } from './host-paths.ts';

type Kind = 'dir' | 'file';

interface GitCall {
  readonly cwd: string | undefined;
  readonly args: readonly string[];
  readonly timeoutMs: number | undefined;
  readonly maxBytes: number | undefined;
}

interface World {
  readonly service: ReturnType<typeof createWorkspaceFsService>;
  readonly gitCalls: GitCall[];
}

function makeWorld(opts: {
  readonly entries: Record<string, Kind>;
  readonly options?: Omit<WorkspaceFsOptions, 'fs' | 'git' | 'homeDir' | 'cwd' | 'now'>;
  readonly now?: () => number;
  readonly git?: (cwd: string | undefined) => string | null;
}): World {
  const { entries } = opts;
  const statOf = (path: string): FileStat => {
    const kind = entries[path];
    if (kind === undefined) {
      throw Object.assign(new Error(`missing ${path}`), { code: 'ENOENT' });
    }
    return {
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
      isSymbolicLink: () => false,
      size: 0,
      mtimeMs: 1,
    };
  };
  const listing = (path: string): FileEntry[] => {
    const prefix = path === '/' ? '/' : `${path}/`;
    const found: FileEntry[] = [];
    for (const [candidate, kind] of Object.entries(entries)) {
      if (candidate === path || !candidate.startsWith(prefix)) continue;
      const name = candidate.slice(prefix.length);
      if (name.includes('/')) continue;
      found.push({
        name,
        isDirectory: () => kind === 'dir',
        isFile: () => kind === 'file',
        isSymbolicLink: () => false,
      });
    }
    return found;
  };
  const base = createNodeFileSystem();
  const fake: Pick<FileSystem, 'stat' | 'realpath' | 'lstat' | 'readdir' | 'mkdir'> = {
    stat: async (path: string) => statOf(path),
    realpath: async (path: string) => {
      statOf(path);
      return resolve(path);
    },
    lstat: async (path: string) => statOf(path),
    readdir: (async (path: string, options?: { readonly withFileTypes?: boolean }) => {
      const found = listing(path);
      return options?.withFileTypes === true ? found : found.map((entry) => entry.name);
    }) as FileSystem['readdir'],
    mkdir: async () => {},
  };
  const fs: FileSystem = { ...base, ...withPosixPaths(fake) };
  const gitCalls: GitCall[] = [];
  const git: GitRunner = {
    exec: async (cwd: string | undefined, args: readonly string[], execOpts?: GitExecOptions) => {
      gitCalls.push({
        cwd,
        args: [...args],
        timeoutMs: execOpts?.timeoutMs,
        maxBytes: execOpts?.maxBytes,
      });
      const stdout = opts.git === undefined ? null : opts.git(cwd === undefined ? undefined : posixKey(cwd));
      if (stdout === null) return { ok: false, code: 'timeout', message: 'fake git failed' };
      return { ok: true, exitCode: 0, stdout, stderr: '', truncated: false };
    },
  };
  const service = createWorkspaceFsService({
    fs,
    git,
    homeDir: () => '/home/user',
    cwd: () => '/workspace',
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.options ?? {}),
  });
  return { service, gitCalls };
}

const names = (files: ReadonlyArray<{ readonly name: string }>): string[] => files.map((entry) => entry.name);

test('workspace defaults are exported and preserve prior cap values', () => {
  assert.deepEqual(
    [...DEFAULT_WORKSPACE_SKIP_DIRS],
    [
      '.git',
      'node_modules',
      'dist',
      'build',
      '.next',
      '.turbo',
      '.cache',
      'coverage',
      '__pycache__',
      '.venv',
      'target',
    ],
  );
  assert.deepEqual(DEFAULT_WORKSPACE_FS_LIMITS, {
    folderListLimit: 200,
    defaultFileLimit: 15,
    maxFileLimit: 50,
    maxRoots: 6,
    cacheMaxRoots: 24,
    cacheTtlMs: 5000,
    gitTimeoutMs: 2500,
    gitMaxBytes: 4 * 1024 * 1024,
    gitMaxFiles: 6000,
    walkMaxFiles: 3000,
    walkMaxDirs: 3000,
    walkMaxDepth: 7,
  });
});

test('workspace skipDirs and walk caps are overridable per service', async () => {
  const entries: Record<string, Kind> = {
    '/work': 'dir',
    '/work/src': 'dir',
    '/work/src/nested': 'dir',
    '/work/vendor': 'dir',
    '/work/node_modules': 'dir',
    '/work/.hidden': 'dir',
    '/work/root.txt': 'file',
    '/work/src/app.ts': 'file',
    '/work/src/nested/deep.ts': 'file',
    '/work/vendor/lib.ts': 'file',
    '/work/node_modules/dep.js': 'file',
    '/work/.hidden/secret.ts': 'file',
  };

  const defaults = makeWorld({ entries }).service;
  const defaultFiles = await defaults.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: false,
    limit: 50,
  });
  assert.deepEqual(names(defaultFiles.files).sort(), ['app.ts', 'deep.ts', 'lib.ts', 'root.txt']);

  // Overriding skipDirs replaces the default skip list (dot dirs stay hidden).
  const customSkip = makeWorld({ entries, options: { skipDirs: ['vendor'] } }).service;
  const skipFiles = await customSkip.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: false,
    limit: 50,
  });
  assert.deepEqual(names(skipFiles.files).sort(), ['app.ts', 'deep.ts', 'dep.js', 'root.txt']);

  const shallow = makeWorld({ entries, options: { walkMaxDepth: 0 } }).service;
  const shallowFiles = await shallow.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: false,
    limit: 50,
  });
  assert.deepEqual(names(shallowFiles.files), ['root.txt']);

  const limitedFiles = makeWorld({ entries, options: { walkMaxFiles: 2 } }).service;
  const limitedFilesResult = await limitedFiles.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: false,
    limit: 50,
  });
  assert.equal(limitedFilesResult.files.length, 2);

  const limitedDirs = makeWorld({ entries, options: { walkMaxDirs: 1 } }).service;
  const limitedDirsResult = await limitedDirs.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: true,
    limit: 50,
  });
  assert.equal(limitedDirsResult.files.filter((entry) => entry.kind === 'directory').length, 1);
});

test('workspace git timeout/maxBytes/maxFiles and folder/result limits override cleanly', async () => {
  const entries: Record<string, Kind> = {
    '/work': 'dir',
    '/work/a': 'dir',
    '/work/b': 'dir',
    '/work/c': 'dir',
    '/work/d': 'dir',
  };
  const gitCaps = makeWorld({
    entries,
    options: {
      gitTimeoutMs: 1234,
      gitMaxBytes: 4096,
      gitMaxFiles: 2,
    },
    git: () => 'a.ts\0b.ts\0c.ts\0d.ts\0',
  });
  const cappedFiles = await gitCaps.service.listWorkspaceFiles({
    cwd: '/work',
    includeDirs: false,
  });
  assert.deepEqual(names(cappedFiles.files), ['a.ts', 'b.ts']);
  assert.equal(cappedFiles.truncated, false);
  assert.deepEqual(gitCaps.gitCalls[0]?.args, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
  ]);
  assert.equal(gitCaps.gitCalls[0]?.timeoutMs, 1234);
  assert.equal(gitCaps.gitCalls[0]?.maxBytes, 4096);

  const resultCaps = makeWorld({
    entries,
    options: {
      folderListLimit: 2,
      defaultFileLimit: 2,
      maxFileLimit: 3,
    },
    git: () => 'a.ts\0b.ts\0c.ts\0d.ts\0',
  });
  const folders = await resultCaps.service.listDirectoryFolders('/work', '/work');
  assert.deepEqual(names(folders.entries), ['a', 'b']);

  const byDefault = await resultCaps.service.listWorkspaceFiles({ cwd: '/work' });
  assert.equal(byDefault.files.length, 2);
  assert.equal(byDefault.truncated, true);

  const capped = await resultCaps.service.listWorkspaceFiles({ cwd: '/work', limit: 99 });
  assert.equal(capped.files.length, 3);
  assert.equal(capped.truncated, true);
  assert.deepEqual(names(capped.files), ['a.ts', 'b.ts', 'c.ts']);
});

test('workspace maxRoots limits extra roots and cacheMaxRoots evicts LRU entries', async () => {
  const rootEntries: Record<string, Kind> = {
    '/rootA': 'dir',
    '/rootB': 'dir',
    '/rootC': 'dir',
    '/extra1': 'dir',
    '/extra2': 'dir',
  };
  const rootFiles: Record<string, string> = {
    '/rootA': 'a.ts\0',
    '/rootB': 'b.ts\0',
    '/rootC': 'c.ts\0',
    '/extra1': 'one.ts\0',
    '/extra2': 'two.ts\0',
  };
  let clock = 1000;
  const capped = makeWorld({
    entries: rootEntries,
    options: { maxRoots: 2 },
    now: () => clock,
    git: (cwd) => (cwd === undefined ? null : (rootFiles[cwd] ?? null)),
  });
  const withExtras = await capped.service.listWorkspaceFiles({
    cwd: '/rootA',
    extraRoots: ['/extra1', '/extra2'],
    includeDirs: false,
    limit: 50,
  });
  assert.deepEqual(names(withExtras.files).sort(), ['a.ts', 'one.ts']);

  const singleSlot = makeWorld({
    entries: rootEntries,
    options: { cacheMaxRoots: 1 },
    now: () => clock,
    git: (cwd) => (cwd === undefined ? null : (rootFiles[cwd] ?? null)),
  });
  await singleSlot.service.listWorkspaceFiles({ cwd: '/rootA', query: 'a' });
  assert.equal(singleSlot.gitCalls.length, 1);
  await singleSlot.service.listWorkspaceFiles({ cwd: '/rootB', query: 'b' });
  assert.equal(singleSlot.gitCalls.length, 2);
  await singleSlot.service.listWorkspaceFiles({ cwd: '/rootA', query: 'a' });
  assert.equal(singleSlot.gitCalls.length, 3);

  const twoSlots = makeWorld({
    entries: rootEntries,
    options: { cacheMaxRoots: 2 },
    now: () => clock,
    git: (cwd) => (cwd === undefined ? null : (rootFiles[cwd] ?? null)),
  });
  clock = 1000;
  await twoSlots.service.listWorkspaceFiles({ cwd: '/rootA', query: 'a' });
  await twoSlots.service.listWorkspaceFiles({ cwd: '/rootB', query: 'b' });
  await twoSlots.service.listWorkspaceFiles({ cwd: '/rootA', query: 'a' });
  assert.equal(twoSlots.gitCalls.length, 2);
});
