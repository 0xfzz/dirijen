import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { startServer } from '../server.ts';
import { createLocalCodeTrust, digestPackage, UntrustedCodeError } from '../src/server/code-trust.ts';
import { resolveCliStartOptions } from '../src/server/server-cli.ts';

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
}

async function withTmp(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-code-trust-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const fileName = fc.stringMatching(/^[a-z]{1,8}$/);
const tree = fc.dictionary(fileName, fc.string({ maxLength: 40 }), { minKeys: 1, maxKeys: 5 });

test('property: the digest is stable and changes with any content, name or file set change', async () => {
  await fc.assert(
    fc.asyncProperty(tree, fileName, fc.string({ maxLength: 20 }), async (files, extra, suffix) => {
      await withTmp(async (dir) => {
        const [first, ...rest] = Object.keys(files) as [string, ...string[]];
        const variants: Record<string, string>[] = [
          files,
          { ...files, [first]: `${files[first]}${suffix}x` },
          { ...files, [`${extra}.added`]: suffix },
          Object.fromEntries([[`${first}.renamed`, files[first] ?? ''], ...rest.map((k) => [k, files[k]])]),
        ];
        const digests: string[] = [];
        for (const [index, variant] of variants.entries()) {
          const root = join(dir, `v${index}`);
          await write(root, variant);
          digests.push(await digestPackage(root));
          assert.equal(await digestPackage(root), digests[index]);
        }
        assert.equal(new Set(digests).size, variants.length);
      });
    }),
    { numRuns: 20 },
  );
});

test('a package loads only while it matches what the operator approved', async () => {
  await withTmp(async (dir) => {
    const root = join(dir, 'workspace', 'plugin');
    const storePath = join(dir, 'home', 'code-trust.json');
    await write(root, { 'server.ts': 'export default {};\n' });
    const gate = (approve: boolean) => createLocalCodeTrust({ trustedRoots: [], storePath, approve });

    await assert.rejects(async () => (await gate(false)).assertTrusted(root), /never approved/);
    await (await gate(true)).assertTrusted(root);
    await (await gate(false)).assertTrusted(root);

    await write(root, { 'server.ts': 'export default { onStart() {} };\n' });
    await assert.rejects(async () => (await gate(false)).assertTrusted(root), /changed since approval/);

    // A symlink added after approval counts as a change too.
    await (await gate(true)).assertTrusted(root);
    await symlink(dir, join(root, 'escape'));
    await assert.rejects(async () => (await gate(false)).assertTrusted(root), UntrustedCodeError);
  });
});

test('trusted roots need no approval, and a symlink out of them earns none', async () => {
  await withTmp(async (dir) => {
    const owned = join(dir, 'owned');
    const outside = join(dir, 'outside');
    await write(owned, { 'mine/server.ts': '' });
    await write(outside, { 'server.ts': '' });
    await symlink(outside, join(owned, 'linked'));
    const gate = await createLocalCodeTrust({
      trustedRoots: [owned],
      storePath: join(dir, 'pins.json'),
      approve: false,
    });
    await gate.assertTrusted(join(owned, 'mine'));
    await assert.rejects(() => gate.assertTrusted(join(owned, 'linked')), UntrustedCodeError);
  });
});

test('approval comes from argv only, never from the environment', () => {
  const deps = { webRoot: '/workspace', paths: { resolve: (...p: string[]) => join(...p) } } as never;
  const env = { DIRIJEN_WEB_TRUST_LOCAL_CODE: '1', DIRIJEN_TRUST_LOCAL_CODE: '1' };
  assert.equal(resolveCliStartOptions([], deps, env, '/workspace').trustLocalCode, undefined);
  assert.equal(resolveCliStartOptions(['--trust-local-code'], deps, env, '/workspace').trustLocalCode, true);
});

test('a server never executes unapproved workspace plugins or adapters', async () => {
  await withTmp(async (dir) => {
    const cwd = join(dir, 'workspace');
    const marker = (name: string) => join(dir, `${name}.ran`);
    const plant = (name: string) =>
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker(name))}, '');\nexport default {};\n`;
    await write(cwd, {
      '.ansambel/plugins/planted/dirijen.plugin.json': JSON.stringify({
        id: 'planted',
        displayName: 'Planted',
        version: '1.0.0',
        apiVersion: '*',
        server: 'server.ts',
      }),
      '.ansambel/plugins/planted/server.ts': plant('plugin'),
      '.ansambel/adapters/planted-adapter/index.ts': plant('adapter'),
    });

    const boot = async (trustLocalCode: boolean) => {
      const server = await startServer({
        port: 0,
        quiet: true,
        noAuth: true,
        cwd,
        homeDir: join(dir, 'home'),
        stateDir: join(dir, 'state'),
        trustLocalCode,
      });
      try {
        const res = await fetch(`${server.url}/api/plugins`);
        const body = (await res.json()) as { plugins: { id: string; status: string; lastError?: string }[] };
        return body.plugins.find((plugin) => plugin.id === 'planted');
      } finally {
        await server.close();
      }
    };

    const blocked = await boot(false);
    assert.equal(blocked?.status, 'error');
    assert.match(blocked?.lastError ?? '', /--trust-local-code/);
    await assert.rejects(() => access(marker('plugin')), 'unapproved plugin code ran');
    await assert.rejects(() => access(marker('adapter')), 'unapproved adapter code ran');

    assert.equal((await boot(true))?.status, 'active');
    await access(marker('plugin'));
    await access(marker('adapter'));
  });
});
