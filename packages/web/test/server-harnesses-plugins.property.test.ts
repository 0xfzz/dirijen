import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import * as fc from 'fast-check';
import { Hono } from 'hono';
import { createDisabledAuthService } from '../src/server/auth.ts';
import { createClientState } from '../src/server/client-state.ts';
import { computeIconUrls, readContainedIcon } from '../src/server/harnesses/assets.ts';
import {
  defaultHarnessSources,
  describeHarnessPath,
  discoverHarnesses,
  readAdapterManifest,
} from '../src/server/harnesses/discovery.ts';
import { classifyInstallSource, packageRootOf } from '../src/server/harnesses/installer.ts';
import { loadHarness } from '../src/server/harnesses/loader.ts';
import { createAdapterHarnessManager } from '../src/server/harnesses/manager.ts';
import { createFsHarnessStorage, isModuleFile } from '../src/server/harnesses/storage.ts';
import { createSqliteHarnessStore } from '../src/server/harnesses/store.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { discoverPlugins, readPluginManifest } from '../src/server/plugins/discovery.ts';
import { resolveHostResources } from '../src/server/plugins/host-resources.ts';
import { createPluginManager, discoverPluginHarnessProviders } from '../src/server/plugins/manager.ts';
import { createPluginAuthService, createPluginClientState } from '../src/server/plugins/readonly-ports.ts';
import { createPluginScopedDb } from '../src/server/plugins/scoped-db.ts';
import { createSqlitePluginLifecycleStore } from '../src/server/plugins/store.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { fcParams } from './setup-fc.ts';

test('server/harnesses/*: discovery, assets, installer, loader, storage, store, and manager edge paths', async () => {
  await fc.assert(
    fc.property(fc.stringMatching(/^[a-z0-9]{1,8}$/), (stem) => {
      assert.equal(isModuleFile(`${stem}.mjs`), true);
      assert.equal(isModuleFile(`${stem}.txt`), false);
    }),
    fcParams,
  );

  const root = await mkdtemp(join(tmpdir(), 'web-harn-full-'));
  const baseAdapterFields = `
    contract: ${CONTRACT_VERSION},
    tier: 'T1',
    capabilities: { streaming: true, resume: false, mcp: false, images: false },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
    onNoAnswer: 'deny',
  `;
  try {
    // 1. discovery + assets + installer + loader + storage + store edge units
    const pkgExportsDir = join(root, 'pkg-exports');
    await mkdir(join(pkgExportsDir, 'assets'), { recursive: true });
    await writeFile(
      join(pkgExportsDir, 'custom.mjs'),
      `export default [
        { id: "a1", name: "A1", capabilities: {}, probe: async () => ({ installed: true }), async *run() {} },
        { id: "a2", name: "A2", capabilities: {}, probe: async () => ({ installed: true }), async *run() {} },
      ];\n`,
    );
    await writeFile(
      join(pkgExportsDir, 'package.json'),
      JSON.stringify({
        name: 'h-exp',
        exports: { '.': { import: './custom.mjs' } },
        dirijenAdapter: {
          id: 'a2',
          displayName: 'Adapter Two',
          contractVersion: CONTRACT_VERSION,
          entry: './custom.mjs',
          icon: { light: './assets/missing-light.svg', dark: './assets/missing-dark.svg' },
        },
      }),
    );
    assert.equal(
      (await describeHarnessPath(pkgExportsDir, 'user'))?.entryPath,
      join(pkgExportsDir, 'custom.mjs'),
    );
    assert.equal((await readAdapterManifest(pkgExportsDir)).manifest?.id, 'a2');

    const badManDir = join(root, 'bad-manifest');
    await mkdir(badManDir, { recursive: true });
    await writeFile(join(badManDir, 'dirijen.adapter.json'), JSON.stringify({ nope: true }));
    assert.equal((await readAdapterManifest(badManDir)).manifest, null);

    // Non-module file & standalone .mjs module file
    const txtFile = join(root, 'readme.txt');
    const soloMod = join(root, 'solo.mjs');
    await writeFile(txtFile, 'hi');
    await writeFile(
      soloMod,
      'export default { id: "solo", name: "Solo", capabilities: {}, probe: async () => ({ installed: true }), async *run() {} };\n',
    );
    assert.equal(await describeHarnessPath(txtFile, 'user'), null);
    assert.equal((await describeHarnessPath(soloMod, 'user'))?.id, 'solo');

    // defaultHarnessSources relative specs & dirs
    const relSources = defaultHarnessSources({
      cwd: root,
      home: root,
      cliSpecs: ['rel.mjs'],
      cliDirs: ['rel-dir'],
      noDefaultAdapters: true,
    });
    assert.ok(relSources.some((s) => s.dir === join(root, 'rel.mjs')));
    assert.ok(relSources.some((s) => s.dir === join(root, 'rel-dir')));

    // assets: missing SVG files -> null, missing root & missing parent dir in readContainedIcon
    const discWithMissingSvg = await describeHarnessPath(pkgExportsDir, 'user');
    assert.equal(await computeIconUrls('a2', discWithMissingSvg ?? undefined), null);
    assert.equal(
      await readContainedIcon({ ...discWithMissingSvg!, root: join(root, 'no-dir') }, 'assets/a.svg'),
      null,
    );
    assert.equal(await readContainedIcon(discWithMissingSvg ?? undefined, 'missing-sub/a.svg'), null);

    // installer: explicit package & path + packageRootOf parent traversal (including / termination line 59-63) & findBuiltinRoot miss (280-281)
    assert.deepEqual(await classifyInstallSource('some-pkg', root, 'package'), {
      kind: 'package',
      specifier: 'some-pkg',
    });
    assert.deepEqual(await classifyInstallSource(soloMod, root, 'path'), { kind: 'path', path: soloMod });
    assert.ok((await packageRootOf('hono', process.cwd())) !== null);
    assert.equal(await packageRootOf(soloMod, root), null);
    assert.equal(await packageRootOf('no-such-pkg-xyz-123', root), null);
    const emptyResources = await resolveHostResources({ root: badManDir, env: {} });
    assert.deepEqual(emptyResources.adapterDirs, []);

    // loader: multi-adapter array matching & non-matching
    const loadedA2 = await loadHarness({
      id: 'a2',
      root: pkgExportsDir,
      source: 'user',
      manifest: null,
      entryPath: join(pkgExportsDir, 'custom.mjs'),
      version: '1.0.0',
    });
    assert.equal(loadedA2.adapter.id, 'a2');
    await assert.rejects(
      () =>
        loadHarness({
          id: 'nomatch',
          root: pkgExportsDir,
          source: 'user',
          manifest: null,
          entryPath: join(pkgExportsDir, 'custom.mjs'),
          version: '1.0.0',
        }),
      /none matches the manifest id/,
    );

    // storage & store edge cases
    const storeNull = createFsHarnessStorage(null);
    assert.equal(storeNull.targetFor('x'), null);
    const db = await openWebDatabase(join(root, 'db'));
    db.db.exec(
      `INSERT INTO adapter_harnesses (id, enabled, priority, settings_json, package_spec, last_error, updated_at)
       VALUES ('bad-arr', 1, 0, '[]', NULL, NULL, 1), ('bad-json', 1, 0, '{bad', NULL, NULL, 1)`,
    );
    const hStore = createSqliteHarnessStore(db.db);
    assert.deepEqual(hStore.load('bad-arr')?.settings, {});
    assert.deepEqual(hStore.load('bad-json')?.settings, {});

    // 2. Full manager lifecycle: npm package install, restart, fail-then-recover, probe, updateSettings rollback, plugin providers, preview/confirm swaps
    const nmRoot = join(root, 'node_modules');
    const pkgAdapterDir = join(nmRoot, 'fake-npm-harness');
    const missingNpmDir = join(nmRoot, 'empty-npm');
    await mkdir(pkgAdapterDir, { recursive: true });
    await writeFile(
      join(pkgAdapterDir, 'package.json'),
      JSON.stringify({ name: 'fake-npm-harness', main: './index.mjs' }),
    );
    await writeFile(
      join(pkgAdapterDir, 'index.mjs'),
      `export function createAdapter(settings = {}) {
        if (settings.failLoad) throw new Error('settings failed');
        return {
          id: 'npm-h',
          name: 'NPM Harness',
          ${baseAdapterFields}
          async probe() { return { installed: true }; },
          async *run() {},
        };
      }\n`,
    );
    await mkdir(missingNpmDir, { recursive: true });
    await writeFile(
      join(missingNpmDir, 'package.json'),
      JSON.stringify({ name: 'empty-npm', exports: { '.': { require: './empty.cjs' } } }),
    );
    await writeFile(join(missingNpmDir, 'empty.cjs'), 'module.exports = {};');

    const builtinDir = join(root, 'builtin-adp');
    await mkdir(join(builtinDir, 'b1'), { recursive: true });
    await writeFile(
      join(builtinDir, 'b1', 'dirijen.adapter.json'),
      JSON.stringify({
        id: 'b1',
        displayName: 'B1',
        contractVersion: CONTRACT_VERSION,
        entry: './index.mjs',
      }),
    );
    await writeFile(
      join(builtinDir, 'b1', 'index.mjs'),
      `export default {
        id: 'b1',
        name: 'B1',
        ${baseAdapterFields}
        async probe() { return { installed: true }; },
        async *run() {},
      };\n`,
    );

    const userDir = join(root, 'user-adp');
    const modDir = join(root, 'mod-src');
    await mkdir(userDir, { recursive: true });
    await mkdir(modDir, { recursive: true });
    const modFile = join(modDir, 'mod-a.mjs');
    const modIndexDir = join(root, 'mod-index-src');
    await mkdir(modIndexDir, { recursive: true });
    const modIndexFile = join(modIndexDir, 'index.mjs');
    const badModFile = join(modDir, 'bad-mod.mjs');
    const failOnceFile = join(modDir, 'fail-once.mjs');
    const modCode = `export default {
        id: 'mod-a',
        name: 'ModA',
        ${baseAdapterFields}
        async probe() { return { installed: true }; },
        async *run() {},
      };\n`;
    await writeFile(modFile, modCode);
    await writeFile(modIndexFile, modCode);
    await writeFile(badModFile, `export default {};\n`);
    await writeFile(
      failOnceFile,
      `let calls = 0;
      export function createAdapter(settings = {}) {
        calls += 1;
        if (settings.bad || calls === 1) throw new Error('init fail');
        return {
          id: 'fail-once',
          name: 'FailOnce',
          ${baseAdapterFields}
          async probe() { return { installed: true }; },
          async *run() {},
        };
      }\n`,
    );
    const failDir = join(modDir, 'fail-pkg');
    await mkdir(failDir, { recursive: true });
    await writeFile(
      join(failDir, 'dirijen.adapter.json'),
      JSON.stringify({
        id: 'fail-once',
        displayName: 'FailOnce',
        contractVersion: CONTRACT_VERSION,
        entry: './fail.mjs',
        settingsSchema: {
          type: 'object',
          properties: { bad: { type: 'boolean' } },
          additionalProperties: true,
        },
      }),
    );
    await writeFile(
      join(failDir, 'fail.mjs'),
      await (await import('node:fs/promises')).readFile(failOnceFile, 'utf8'),
    );

    // Seed npm-gone record to test warn log when stored packageSpec no longer resolves
    hStore.save({
      id: 'gone-pkg',
      enabled: true,
      priority: 0,
      settings: {},
      packageSpec: 'nonexistent-pkg-999',
      lastError: null,
      updatedAt: 1,
    });
    // Seed fake-npm-harness in store so start() exercises packageSpec resolution (lines 434-445)
    hStore.save({
      id: 'npm-h',
      enabled: true,
      priority: 0,
      settings: {},
      packageSpec: 'fake-npm-harness',
      lastError: null,
      updatedAt: 1,
    });

    let blockUnregister = false;
    const realDirijen = await createDirijen({ stateDir: join(root, 'c1'), adapters: [] });
    const origUnreg = realDirijen.adapters.unregister.bind(realDirijen.adapters);
    (realDirijen.adapters as { unregister: typeof origUnreg }).unregister = async (id, o) => {
      if (blockUnregister && !o?.force) throw new Error('turn is currently running');
      return origUnreg(id, o);
    };

    const logBuffer = new LogBuffer();
    const hooks = createServerHookPipeline();
    const mgr = await createAdapterHarnessManager({
      dirijen: realDirijen,
      db: db.db,
      sources: [
        { type: 'builtin', dir: builtinDir },
        { type: 'workspace', dir: modDir },
        { type: 'user', dir: userDir },
      ],
      cwd: root,
      noDefaultAdapters: true,
      logBuffer,
      hooks,
    });
    await mgr.start();

    // Upsert existing discovered entry + recover from lastError on updateSettings
    await discoverHarnesses(mgr.sources);
    assert.equal(mgr.iconUrlsFor('b1'), null);
    assert.ok((await mgr.get('fail-once')).error);
    // Second call succeeds and clears the load error (lines 213-216)
    await mgr.updateSettings('fail-once', { bad: false });
    assert.equal((await mgr.get('fail-once')).error, null);
    // Now reload with failing settings -> rolls back and keeps working adapter (lines 775-784)
    const afterRollback = await mgr.updateSettings('fail-once', { bad: true });
    assert.equal(afterRollback.adapter.error, 'init fail');
    assert.equal((await mgr.get('b1')).id, 'b1');

    // Probe loaded vs unloaded
    assert.equal((await mgr.probe('b1')).adapter.id, 'b1');
    blockUnregister = true;
    await assert.rejects(() => mgr.disable('b1'), /turn is currently running/);
    blockUnregister = false;
    await mgr.disable('b1', { force: true });
    assert.equal((await mgr.get('b1')).enabled, false);
    await assert.rejects(() => mgr.probe('b1'), /not loaded/);
    await assert.rejects(() => mgr.uninstall('b1'), /builtin harness cannot be uninstalled/);

    // preview errors & install/hook swaps
    await assert.rejects(
      () => mgr.preview({ source: 'hono', kind: 'package' }),
      /preview needs a local directory/,
    );
    await assert.rejects(() => mgr.preview({ source: txtFile }), /not a harness/);
    const prev = await mgr.preview({ source: modFile });
    assert.equal(prev.id, 'mod-a');
    // Overwrite without overwrite: true -> 409 ADAPTER_EXISTS
    await assert.rejects(() => mgr.install({ source: modFile, overwrite: false }), /already installed/);
    // Hook reassigns source to non-harness -> 400
    let hookSourceOverride = txtFile;
    let hookIdOverride: string | undefined;
    const unInstallHook = hooks.use('adapter.beforeInstall', async (p: Record<string, unknown>) => ({
      ...p,
      source: hookSourceOverride,
      ...(hookIdOverride ? { adapterId: hookIdOverride } : {}),
    }));
    await assert.rejects(() => mgr.install({ source: modFile, overwrite: true }), /not a harness/);
    // Hook reassigns source -> invalid module -> 400
    hookSourceOverride = badModFile;
    await assert.rejects(() => mgr.install({ source: modFile, overwrite: true }), /exports no adapter/);
    // Hook reassigns adapterId -> builtin id -> 400 builtin refusal
    hookSourceOverride = modFile;
    hookIdOverride = 'b1';
    await assert.rejects(() => mgr.install({ source: modFile, overwrite: true }), /builtin harness/);
    hookIdOverride = 'mod-copied';
    // Module named mod-a.mjs without manifest hits copied===null guard (line 369), then index.mjs succeeds
    await assert.rejects(() => mgr.install({ source: failDir, overwrite: true }), /loadable module entry/);
    hookSourceOverride = modIndexFile;
    await mgr.install({ source: failDir, overwrite: true });
    unInstallHook();

    // Package install missing & empty & valid
    await assert.rejects(() => mgr.install({ source: 'no-such-pkg-888', kind: 'package' }), /not installed/);
    await assert.rejects(() => mgr.install({ source: 'empty-npm', kind: 'package' }), /exposes no adapter/);
    await assert.rejects(() => mgr.install({ source: txtFile }), /not a harness/);
    await mgr.install({ source: 'fake-npm-harness', kind: 'package', overwrite: true });

    // Reload failure branch (line 718) & uninstall with hook overriding id to builtin (line 811)
    const relFail = await mgr.reload('fail-once');
    assert.equal(relFail.adapter.id, 'fail-once');
    const unUninst = hooks.use('adapter.beforeUninstall', async (p: Record<string, unknown>) => ({
      ...p,
      adapterId: 'b1',
    }));
    await assert.rejects(() => mgr.uninstall('mod-a'), /builtin harness cannot be uninstalled/);
    unUninst();

    // Plugin providers: displace builtin 'b1' (491-509 & 582, 585-586), createAdapterSpecs (533-534), and async dispose race (510-519)
    const provMod = defineAdapter({
      id: 'b1',
      name: 'PluginDisplaceBuiltin',
      tier: 'T1',
      capabilities: { streaming: true, resume: false, mcp: false, images: false },
      auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
      attention: {
        structured: false,
        kinds: [],
        outcomes: [],
        persistence: 'none',
        policyBinding: false,
        policyIntercept: false,
      },
      onNoAnswer: 'deny',
      probe: async () => ({ installed: true, binary: 'probe', version: '0.0.0', auth: { state: 'unknown' } }),
      async *run() {},
    });
    const dShadow = mgr.registerPluginProvider('plug-shadow', {
      id: 'mod-a',
      createAdapters: async () => [defineAdapter({ ...provMod, id: 'mod-a' })],
    });
    await new Promise((r) => setTimeout(r, 15));
    dShadow();
    await mgr.enable('b1');
    const d1 = mgr.registerPluginProvider('plug-1', {
      id: 'b1',
      createAdapters: async () => [provMod],
    });
    await new Promise((r) => setTimeout(r, 25));
    d1();
    await new Promise((r) => setTimeout(r, 25)); // let d1() finish restoring builtin b1 before racing d1Race
    // Intercept register() once to fire dispose mid-instantiateAndSwap (lines 510-519)
    const origReg = realDirijen.adapters.register.bind(realDirijen.adapters);
    let midDisposeHook: (() => void) | undefined;
    (realDirijen.adapters as { register: typeof origReg }).register = async (adp, o) => {
      const registered = await origReg(adp, o);
      if (midDisposeHook) {
        const fn = midDisposeHook;
        midDisposeHook = undefined;
        fn();
      }
      return registered;
    };
    const provRace = defineAdapter({ ...provMod, id: 'b1' });
    const d1Race = mgr.registerPluginProvider('plug-1r', {
      id: 'b1',
      createAdapters: async () => [provRace],
    });
    midDisposeHook = d1Race;
    await new Promise((r) => setTimeout(r, 25));
    // Fresh plugin adapter disposed mid-instantiateAndSwap hits line 518
    const provFreshRace = defineAdapter({ ...provMod, id: 'plug-fresh-race' });
    const dFreshRace = mgr.registerPluginProvider('plug-fr', {
      id: 'plug-fresh-race',
      createAdapters: async () => [provFreshRace],
    });
    midDisposeHook = dFreshRace;
    await new Promise((r) => setTimeout(r, 25));
    // Completed createAdapterSpecs with valid ExecAdapterSpec hits line 534 before dispose
    const dSpecOk = mgr.registerPluginProvider('plug-2so', {
      id: 'p-spec-ok',
      createAdapterSpecs: async () => [
        {
          id: 'p-spec-ok',
          name: 'ExecOk',
          auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
          launch: { argv: ['echo'], prompt: { via: 'stdin', format: 'raw' } },
          rules: [],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 25));
    dSpecOk();
    // Delayed createAdapterSpecs resolved AFTER dispose hits line 531
    const dSpecRace = mgr.registerPluginProvider('plug-2sr', {
      id: 'p-spec-race',
      createAdapterSpecs: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return [
          {
            id: 'p-spec-race',
            name: 'ExecR',
            auth: {
              allowed: ['none'],
              orchestratorConsumerOAuth: 'allowed',
              requiresUnmodifiedBinary: false,
            },
            launch: { argv: ['echo'], prompt: { via: 'stdin', format: 'raw' } },
            rules: [],
          },
        ];
      },
    });
    dSpecRace();
    const d2 = mgr.registerPluginProvider('plug-2', {
      id: 'p-exec',
      createAdapterSpecs: async () => [{ id: 'p-exec', name: 'Exec', launch: { argv: ['echo'] }, rules: [] }],
    });
    await new Promise((r) => setTimeout(r, 15));
    d2();
    const d2Race = mgr.registerPluginProvider('plug-2r', {
      id: 'p-exec-race',
      createAdapterSpecs: async () => [
        { id: 'p-exec-race', name: 'ExecR', launch: { argv: ['echo'] }, rules: [] },
      ],
    });
    d2Race();
    const d3 = mgr.registerPluginProvider('plug-3', { id: 'info-fmt_id', description: 'Info description' });
    const d4 = mgr.registerPluginProvider('plug-4', { id: 'info-fmt_id', description: 'Ignored duplicate' });
    const d5 = mgr.registerPluginProvider('plug-5', {
      id: 'boom-prov',
      createAdapters: async () => {
        throw new Error('prov boom');
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    d3();
    d4();
    d5();
    await mgr.dispose();
    await realDirijen.close();

    // Test "no managed adapter directory" error branch in installDiscovered
    const noUserMgr = await createAdapterHarnessManager({
      dirijen: await createDirijen({ stateDir: join(root, 'c2'), adapters: [] }),
      db: db.db,
      sources: [],
      cwd: root,
      hooks,
    });
    await assert.rejects(() => noUserMgr.install({ source: modFile }), /no managed adapter directory/);
    await noUserMgr.dispose();
    await db.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('server/plugins/*: discovery, readonly-ports, scoped-db, store, and manager edge paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'web-plug-full-'));
  try {
    // discovery edge cases: package.json version fallback, malformed json, package.json#dirijen, unreadable source
    const pRoot = join(root, 'plugs');
    const pPkg = join(pRoot, 'p-pkg');
    const pDirijenKey = join(pRoot, 'p-key');
    const pBad = join(pRoot, 'p-bad');
    const pBadPkgOnly = join(pRoot, 'p-bad-pkg-only');
    const pMissingSrc = join(root, 'does-not-exist-plugin-root');
    await mkdir(pPkg, { recursive: true });
    await mkdir(pDirijenKey, { recursive: true });
    await mkdir(pBad, { recursive: true });
    await mkdir(pBadPkgOnly, { recursive: true });
    await writeFile(
      join(pPkg, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'p-pkg', displayName: 'Pkg', apiVersion: '*' }),
    );
    await writeFile(join(pPkg, 'package.json'), JSON.stringify({ version: '2.3.4' }));
    await writeFile(
      join(pDirijenKey, 'package.json'),
      JSON.stringify({
        name: 'p-key',
        version: '1.0.0',
        dirijen: { id: 'p-key', displayName: 'Key', apiVersion: '*' },
      }),
    );
    await writeFile(join(pBad, 'dirijen.plugin.json'), '{bad');
    await writeFile(join(pBadPkgOnly, 'package.json'), '{bad');
    await symlink(join(pRoot, 'missing-target'), join(pRoot, 'dangling-sym'));
    await discoverPlugins([
      { type: 'user', dir: pRoot },
      { type: 'user', dir: pMissingSrc },
    ]);
    await writeFile(
      join(pDirijenKey, 'package.json'),
      JSON.stringify({ version: '1.1.0', dirijen: { id: 'p-key', displayName: 'Key', apiVersion: '*' } }),
    );
    const pBadPkg = join(pRoot, 'p-bad-pkg');
    const pBadProp = join(pRoot, 'p-bad-prop');
    const pBadManFields = join(pRoot, 'p-bad-fields');
    await mkdir(pBadPkg, { recursive: true });
    await mkdir(pBadProp, { recursive: true });
    await mkdir(pBadManFields, { recursive: true });
    await writeFile(join(pBadPkg, 'package.json'), '{bad json');
    await writeFile(join(pBadProp, 'package.json'), JSON.stringify({ dirijen: { invalid: true } }));
    await writeFile(join(pBadManFields, 'dirijen.plugin.json'), JSON.stringify({ invalid: true }));
    await writeFile(join(pBad, 'dirijen.plugin.json'), '{bad json');
    assert.equal((await readPluginManifest(pPkg))?.version, '2.3.4');
    assert.equal((await readPluginManifest(pDirijenKey))?.id, 'p-key');
    assert.equal(await readPluginManifest(pBad), null);
    assert.equal(await readPluginManifest(pBadManFields), null);
    assert.equal(await readPluginManifest(pBadProp), null);
    await writeFile(
      join(pRoot, 'p-pkg-badjson', 'dirijen.plugin.json'),
      JSON.stringify({ id: 'x', displayName: 'X', apiVersion: '*' }),
    ).catch(() => {});
    const pWithBadPkg = join(pRoot, 'p-with-bad-pkg');
    await mkdir(pWithBadPkg, { recursive: true });
    await writeFile(
      join(pWithBadPkg, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'p-badpkg', displayName: 'BP', apiVersion: '*' }),
    );
    await writeFile(join(pWithBadPkg, 'package.json'), '{bad');
    assert.equal((await readPluginManifest(pWithBadPkg))?.id, 'p-badpkg');
    assert.deepEqual(await discoverPlugins([{ type: 'workspace', dir: join(root, 'missing-dir') }]), []);

    // scoped-db + store edge branches
    const db = await openWebDatabase(join(root, 'pdb'));
    db.db.exec(
      `INSERT INTO plugins (id, source_type, source_path, version, enabled, load_order, priority_override, granted_caps_json, status, last_error, updated_at)
       VALUES ('plug-test', 'workspace', '/w', '1.0.0', 1, 0, NULL, '{}', 'active', NULL, 1)`,
    );
    const sdb = createPluginScopedDb(db.db, 'plug-test');
    sdb.set('a', 1, 'global');
    sdb.set('b', 2, 'global');
    assert.deepEqual(sdb.keys('global'), ['a', 'b']);
    assert.deepEqual(sdb.all('global'), { a: 1, b: 2 });
    assert.throws(
      () =>
        sdb.migrate(1, () => {
          throw new Error('mig fail');
        }),
      /mig fail/,
    );
    assert.equal(
      sdb.transaction(() => 'ok'),
      'ok',
    );
    db.db.exec(
      `INSERT INTO plugin_kv (plugin_id, scope_key, key, value_json, updated_at) VALUES ('plug-test', 'global', 'bad-kv', '{bad-json', 1)`,
    );
    assert.equal(sdb.get('bad-kv', 'global'), undefined);
    assert.throws(
      () =>
        sdb.transaction(() => {
          throw new Error('tx fail');
        }),
      /tx fail/,
    );

    const pStore = createSqlitePluginLifecycleStore(db.db);
    assert.deepEqual(pStore.load('plug-test')?.grantedCaps, []);
    db.db.exec(
      `INSERT INTO plugins (id, source_type, source_path, version, enabled, load_order, priority_override, granted_caps_json, status, last_error, updated_at)
       VALUES ('bad-store', 'workspace', '/w', '1.0.0', 1, 1, NULL, '{bad', 'active', NULL, 1)`,
    );
    assert.deepEqual(pStore.load('bad-store')?.grantedCaps, []);

    // readonly-ports: invoke all 12 facade methods + AuthService.enabled
    const stateDir = join(root, 'cs');
    await mkdir(stateDir, { recursive: true });
    const cs = await createClientState(stateDir);
    const ws = await cs.createWorkspace({ name: 'RO' });
    const roState = createPluginClientState(cs);
    assert.ok(roState.listWorkspaces().length >= 1);
    assert.equal(roState.getWorkspace(ws.id).id, ws.id);
    assert.deepEqual(roState.listPanes(), []);
    assert.throws(() => roState.getPane('nope'));
    assert.deepEqual(roState.sessionIdsInWorkspace(ws.id), []);
    assert.equal(roState.getDraft('s1'), null);
    assert.deepEqual(roState.listPromptHistory(), []);
    assert.equal(roState.isAttachmentReferenced('a1'), false);
    assert.deepEqual(roState.listSessions([]), []);
    assert.deepEqual(roState.decorateMessages('s1', []), []);
    assert.throws(() =>
      roState.decorateSession({
        id: 'missing-s',
        adapterId: 'demo',
        cwd: '/w',
        state: 'idle',
        updatedAt: 1,
      } as never),
    );
    assert.equal(createPluginAuthService(createDisabledAuthService()).enabled, false);

    // manager + discoverPluginHarnessProviders edge cases (provider single & array + broken provider + logging + db + events catch + middleware/override routing)
    const hpRoot = join(root, 'hp-plugs');
    const hpGood = join(hpRoot, 'hp-good');
    const hpBroken = join(hpRoot, 'hp-broken');
    const hpDup1 = join(hpRoot, 'dup1');
    const hpDup2 = join(hpRoot, 'dup2');
    for (const d of [hpGood, hpBroken, hpDup1, hpDup2]) await mkdir(d, { recursive: true });
    await writeFile(
      join(hpGood, 'dirijen.plugin.json'),
      JSON.stringify({
        id: 'hp-good',
        displayName: 'HP',
        apiVersion: '*',
        server: './srv.mjs',
        capabilities: ['harness:provider', 'db:own-tables', 'events:publish', 'wire:routes', 'wire:override'],
      }),
    );
    const reqHere = createRequire(import.meta.url);
    const honoEntry = reqHere.resolve('hono');
    await writeFile(
      join(hpGood, 'srv.mjs'),
      `import { Hono } from ${JSON.stringify(honoEntry)};
      export const harnessProvider = { id: 'prov-1' };
      export const harnessProviders = [{ id: 'prov-2' }];
      export function onStart(ctx) {
        ctx.log.debug('d', { a: 1 });
        ctx.log.info('i');
        ctx.log.warn('w', { b: 2 });
        ctx.log.error('e');
        void ctx.db.db;
        void ctx.harness.providers;
        void ctx.harness.listManaged();
        void ctx.harness.getManaged('missing');
        const un = ctx.harness.registerProvider({ id: 'plug-dyn' });
        ctx.events.publish('test.ev', { x: 1 });
        const ov = new Hono();
        ov.get('/api/only-override', (c) => c.json({ ov: true }));
        ctx.routes.mount('/api/only-override', ov);
        const own = new Hono();
        own.get('/ping', (c) => c.json({ ok: true }));
        ctx.routes.mount('/api/plugins/hp-good', own);
        try {
          ctx.routes.mount('/', new Hono());
        } catch {}
        return () => un();
      }\n`,
    );
    await writeFile(
      join(hpBroken, 'dirijen.plugin.json'),
      JSON.stringify({
        id: 'hp-broken',
        displayName: 'Bad',
        apiVersion: '*',
        server: './bad.mjs',
        capabilities: ['harness:provider'],
      }),
    );
    await writeFile(join(hpBroken, 'bad.mjs'), 'throw new Error("broken module");\n');
    // Quarantine on missing dependency (lines 241-245) + duplicate collision
    await writeFile(
      join(hpDup1, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'dup-id', displayName: 'D1', apiVersion: '*', requires: ['no-such-dep'] }),
    );
    await writeFile(
      join(hpDup2, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'dup-id', displayName: 'D2', apiVersion: '*' }),
    );

    const logBuffer = new LogBuffer();
    const preProviders = await discoverPluginHarnessProviders({
      db: db.db,
      sources: [{ type: 'builtin', dir: hpRoot }],
      logBuffer,
    });
    assert.ok(preProviders.some((p) => p.id === 'prov-1'));

    const dirijen = await createDirijen({ stateDir: join(root, 'dir-core'), adapters: [] });
    const hooks = createServerHookPipeline();
    hooks.use('events.onPublish', () => {
      throw new Error('hook boom');
    });
    const pMgr = await createPluginManager({
      db: db.db,
      dirijen,
      clientState: cs,
      auth: createDisabledAuthService(),
      logBuffer,
      version: '0.1.0',
      startedAt: Date.now(),
      cwd: root,
      defaultAttentionTimeoutMs: 5000,
      sources: [{ type: 'builtin', dir: hpRoot }],
      hooks,
    });
    await new Promise((r) => setTimeout(r, 20));
    const app = new Hono();
    pMgr.mountOverrideRoutes(app);
    pMgr.mountMiddleware(app);
    app.get('/api/unmatched', (c) => c.json({ core: true }));
    pMgr.mountRoutes(app);
    app.get('/api/plugins/unknown/fall', (c) => c.json({ fallback: true }));
    assert.equal((await app.fetch(new Request('http://example.com/api/unmatched'))).status, 200);
    assert.equal((await app.fetch(new Request('http://example.com/api/plugins/hp-good/ping'))).status, 200);
    assert.equal((await app.fetch(new Request('http://example.com/api/plugins/unknown/fall'))).status, 200);

    await pMgr.manager.shutdown();
    await dirijen.close();
    await cs.close();
    await db.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
