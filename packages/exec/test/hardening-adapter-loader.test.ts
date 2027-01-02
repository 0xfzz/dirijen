import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('adapter loading really imports valid links, invalidates edited caches, and rejects invalid factories in isolation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-adapter-import-'));
  const script = join(root, 'probe.mjs');
  const loaderUrl = pathToFileURL(resolve(repoRoot, 'packages/exec/src/adapter-loader.ts')).href;
  const moduleLoaderUrl = pathToFileURL(resolve(repoRoot, 'packages/platform/src/module-loader.ts')).href;
  const source = `
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importAdapterModule, resolveAdapterExports } from ${JSON.stringify(loaderUrl)};
import { resolveContainedEntry } from ${JSON.stringify(moduleLoaderUrl)};
const base = await mkdtemp(join(tmpdir(), 'dirijen-adapter-fixture-'));
const dir = join(base, 'repo');
await mkdir(dir);
try {
const entry = join(dir, 'valid.mjs');
const alias = join(dir, 'alias.mjs');
const outside = join(base, 'outside.mjs');
const moduleSource = (id) => 'export function createAdapter() { return { id: ' + JSON.stringify(id) + ', async *run() {} }; }\\n';
await writeFile(entry, moduleSource('first'));
await writeFile(outside, moduleSource('outside'));
await symlink(entry, alias);
await symlink(outside, join(dir, 'outside-link.mjs'));
const resolved = resolveContainedEntry(dir, './alias.mjs');
assert.equal(resolved, realpathSync(entry));
assert.equal(resolveContainedEntry(dir, './outside-link.mjs'), null);
const firstModule = await importAdapterModule(alias);
const first = await resolveAdapterExports(firstModule);
assert.equal(first.ok, true);
if (first.ok) assert.equal(first.adapters[0]?.id, 'first');
const repeated = await importAdapterModule(alias);
assert.equal(repeated, firstModule);
await writeFile(entry, moduleSource('second-version'));
const editedModule = await importAdapterModule(alias);
const edited = await resolveAdapterExports(editedModule);
assert.equal(edited.ok, true);
if (edited.ok) assert.equal(edited.adapters[0]?.id, 'second-version');
const invalidPath = join(dir, 'invalid.mjs');
await writeFile(invalidPath, 'export function createAdapter() { return { notAnAdapter: true }; }\\n');
const invalid = await resolveAdapterExports(await importAdapterModule(invalidPath));
assert.equal(invalid.ok, false);
if (!invalid.ok) assert.equal(invalid.reason, 'no-adapters');
console.log('isolated adapter import scenarios passed');
} finally {
await rm(base, { recursive: true, force: true });
}
`;
  await writeFile(script, source);
  const child = spawn(process.execPath, [script], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  try {
    const exitCode = await new Promise<number | null>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('exit', resolveExit);
    });
    assert.equal(exitCode, 0, `child failed: ${stderr}\n${stdout}`);
    assert.match(stdout, /isolated adapter import scenarios passed/);
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(root, { recursive: true, force: true });
  }
});
