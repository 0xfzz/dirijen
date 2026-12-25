import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type AdapterFailure,
  createAdapterLoader,
  dedupeAdapters,
  loadReadOnlyAdapters,
} from '../src/cli/wrappers.ts';

const adapterModule = (id: string, bumpGlobal = false) => `
${bumpGlobal ? 'globalThis.__dirijenAdapterLoads = (globalThis.__dirijenAdapterLoads ?? 0) + 1;\n' : ''}export default {
  contract: '1',
  id: '${id}',
  name: '${id}',
  tier: 'T2',
  capabilities: { streaming: false, resume: false, mcp: false, images: false },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
  probe: async () => ({ installed: true, binary: '${id}', version: '1', auth: { state: 'unknown' } }),
  async *run() { yield { type: 'turn.completed', stopReason: 'end_turn' }; },
};
`;

async function writeAdapterDir(
  parent: string,
  name: string,
  id: string,
  bumpGlobal = false,
): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ name: `@example/${name}`, main: './index.mjs' }),
  );
  await writeFile(join(dir, 'index.mjs'), adapterModule(id, bumpGlobal));
  return dir;
}

test('AdapterLoader discovers from configured roots, dedupes explicit+discovered, and loads once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-adapter-loader-'));
  const previous = (globalThis as { __dirijenAdapterLoads?: number }).__dirijenAdapterLoads;
  try {
    const adaptersRoot = join(root, 'adapters');
    const adapterDir = await writeAdapterDir(adaptersRoot, 'alpha', 'loader-alpha', true);
    const duplicateDir = await writeAdapterDir(adaptersRoot, 'beta', 'loader-alpha');

    const failures: AdapterFailure[] = [];
    const loader = createAdapterLoader({
      cwd: root,
      home: root,
      includeDefaultRoots: false,
      roots: [adaptersRoot],
      onFailure: (failure) => failures.push(failure),
    });
    const loaded = await loader.load({ explicitSpecifiers: [adapterDir], discover: true });
    assert.deepEqual(
      loaded.adapters.map((adapter) => adapter.id),
      ['loader-alpha'],
    );
    assert.equal(
      (globalThis as { __dirijenAdapterLoads?: number }).__dirijenAdapterLoads,
      1,
      'explicit adapter directory was skipped by discovery instead of imported twice',
    );
    assert.equal(failures.length, 0);
    assert.ok(duplicateDir.length > 0);

    const readOnly = await loadReadOnlyAdapters({
      cwd: root,
      home: root,
      includeDefaultRoots: false,
      roots: [adaptersRoot],
      onFailure: (failure) => failures.push(failure),
    });
    assert.deepEqual(
      readOnly.map((adapter) => adapter.id),
      ['loader-alpha'],
    );
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, '__dirijenAdapterLoads');
    else (globalThis as { __dirijenAdapterLoads?: number }).__dirijenAdapterLoads = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('AdapterLoader logs broken discovered adapters and dedupes by id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-adapter-loader-fail-'));
  try {
    const adaptersRoot = join(root, 'adapters');
    await writeAdapterDir(adaptersRoot, 'good', 'loader-good');
    const brokenDir = join(adaptersRoot, 'broken');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, 'package.json'), JSON.stringify({ name: 'broken', main: './index.mjs' }));
    await writeFile(join(brokenDir, 'index.mjs'), 'throw new Error("boom from adapter");\n');

    const failures: AdapterFailure[] = [];
    const loader = createAdapterLoader({
      cwd: root,
      home: root,
      includeDefaultRoots: false,
      roots: [adaptersRoot],
      onFailure: (failure) => failures.push(failure),
    });
    const loaded = await loader.load({ discover: true });
    assert.deepEqual(
      loaded.adapters.map((adapter) => adapter.id),
      ['loader-good'],
    );
    assert.equal(failures.length, 1);
    assert.match(failures[0]?.source ?? '', /broken$/);
    assert.match(failures[0]?.message ?? '', /boom from adapter/);

    const duplicate = dedupeAdapters(loaded.adapters.concat(loaded.adapters));
    assert.equal(duplicate.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
