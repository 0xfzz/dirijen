import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNodeFileSystem } from '../src/fs.ts';
import type { GitRunner } from '../src/git.ts';
import { createWorkspaceFsService } from '../src/workspace-fs.ts';

test('workspace Git entries stay lexically and canonically inside the root while retaining valid links', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dirijen-workspace-containment-'));
  try {
    const root = join(base, 'repo');
    await mkdir(join(root, 'nested'), { recursive: true });
    await mkdir(join(base, 'outside-dir'));
    await writeFile(join(root, 'kept.ts'), 'export const kept = true;\n');
    await writeFile(join(base, 'outside.ts'), 'export const outside = true;\n');
    await symlink(join(root, 'kept.ts'), join(root, 'nested', 'valid-link.ts'));
    await symlink(join(base, 'outside.ts'), join(root, 'outside-link.ts'));
    await symlink(join(base, 'outside-dir'), join(root, 'outside-dir-link'));

    const entries = [
      join(base, 'outside.ts'),
      '../outside.ts',
      'nested/../../outside.ts',
      '..\\outside.ts',
      'outside-link.ts',
      'outside-dir-link/missing.ts',
      'kept.ts',
      'nested/valid-link.ts',
    ];
    const git: GitRunner = {
      exec: async () => ({
        ok: true,
        exitCode: 0,
        stdout: `${entries.join('\0')}\0`,
        stderr: '',
        truncated: false,
      }),
    };
    const fs = createNodeFileSystem();
    const canonicalRoot = await fs.realpath(root);
    const service = createWorkspaceFsService({ fs, git });
    const result = await service.listWorkspaceFiles({ cwd: root, includeDirs: false, limit: 50 });

    assert.deepEqual(result.files.map((entry) => entry.relPath).sort(), ['kept.ts', 'nested/valid-link.ts']);
    for (const entry of result.files) {
      assert.ok(!entry.fullPath.includes('outside'));
      assert.equal((await fs.realpath(entry.fullPath)).startsWith(canonicalRoot), true);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
