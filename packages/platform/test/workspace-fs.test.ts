import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createNodeFileSystem, type FileEntry, type FileSystem } from '../src/fs.ts';
import { createWorkspaceFsService, WorkspaceFsError } from '../src/workspace-fs.ts';
import { withPosixPaths } from './host-paths.ts';

test('workspace-fs service uses the injected filesystem port', async () => {
  const real = createNodeFileSystem();
  const entries = new Map<string, FileEntry[]>([
    [
      '/workspace/home',
      [
        {
          name: 'repo',
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
        },
      ],
    ],
    ['/workspace/home/repo', []],
  ]);
  let created = '';
  const fake: Pick<FileSystem, 'stat' | 'readdir' | 'mkdir'> = {
    stat: async (path) => {
      if (entries.has(path)) {
        return {
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          size: 0,
          mtimeMs: 1,
        };
      }
      throw Object.assign(new Error(`missing ${path}`), { code: 'ENOENT' });
    },
    readdir: (async (path: string, options?: { readonly withFileTypes?: boolean }) => {
      const list = entries.get(path) ?? [];
      return options?.withFileTypes === true ? list : list.map((entry) => entry.name);
    }) as FileSystem['readdir'],
    mkdir: async (path) => {
      if (entries.has(path)) throw Object.assign(new Error(`EEXIST: ${path}`), { code: 'EEXIST' });
      created = path;
      entries.set(path, []);
    },
  };
  const fs: FileSystem = { ...real, ...withPosixPaths(fake) };

  const service = createWorkspaceFsService({
    fs,
    git: {
      exec: async () => ({ ok: false, code: 'spawn-error', message: 'git disabled for fake' }),
    },
    homeDir: () => '/workspace/home',
    cwd: () => '/workspace/home',
  });

  const listed = await service.listDirectoryFolders();
  assert.equal(listed.home, resolve('/workspace/home'));
  assert.deepEqual(
    listed.entries.map((entry) => entry.name),
    ['repo'],
  );

  const made = await service.createDirectory('/workspace/home', 'new');
  assert.equal(created, '/workspace/home/new');
  assert.equal(made.path, resolve('/workspace/home/new'));

  await assert.rejects(
    () => service.createDirectory('/workspace/home', 'repo'),
    (error: unknown) =>
      error instanceof WorkspaceFsError &&
      error.kind === 'conflict' &&
      error.code === 'INVALID_STATE' &&
      error.status === 409,
  );
  await assert.rejects(
    () => service.createDirectory('/workspace/home', '../bad'),
    (error: unknown) =>
      error instanceof WorkspaceFsError &&
      error.kind === 'invalid-input' &&
      error.code === 'INVALID_BODY' &&
      error.status === 400,
  );
});
