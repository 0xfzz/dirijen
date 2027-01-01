import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createNodeFileSystem } from '../src/fs.ts';
import type { GitRunner } from '../src/git.ts';
import { createWorkspaceFsService } from '../src/workspace-fs.ts';
import { fcParams } from './setup-fc.ts';

const INVALID_GIT_PATHS = [
  '../outside.ts',
  '../../outside.ts',
  '..\\outside.ts',
  'nested/../../outside.ts',
  '/tmp/outside.ts',
  'C:\\outside.ts',
  'C:/outside.ts',
] as const;
const VALID_GIT_PATHS = ['kept.ts', './kept.ts', 'nested/missing.ts'] as const;

test('property: arbitrary untrusted Git names never escape the canonical workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-workspace-property-'));
  try {
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, 'kept.ts'), 'export {};\n');
    const fs = createNodeFileSystem();
    const canonicalRoot = await fs.realpath(root);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...INVALID_GIT_PATHS, ...VALID_GIT_PATHS), { minLength: 1, maxLength: 20 }),
        async (rawFiles) => {
          const git: GitRunner = {
            exec: async () => ({
              ok: true,
              exitCode: 0,
              stdout: `${rawFiles.join('\0')}\0`,
              stderr: '',
              truncated: false,
            }),
          };
          const service = createWorkspaceFsService({ fs, git });
          const result = await service.listWorkspaceFiles({ cwd: root, includeDirs: false, limit: 50 });
          for (const entry of result.files) {
            assert.ok(
              VALID_GIT_PATHS.some(
                (valid) => entry.relPath === valid || (valid === './kept.ts' && entry.relPath === 'kept.ts'),
              ),
            );
            assert.equal(isAbsolute(entry.relPath), false);
            assert.equal(entry.relPath.split('/').includes('..'), false);
            const canonicalEntry = await fs
              .realpath(entry.fullPath)
              .catch(async () => join(await fs.realpath(dirname(entry.fullPath)), basename(entry.fullPath)));
            const rel = relative(canonicalRoot, canonicalEntry);
            assert.ok(rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
          }
        },
      ),
      { ...fcParams, numRuns: 50 },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
