import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_VERSION, CONTRACT_VERSION } from '@dirijen/platform/config';
import { scaffoldPlugin } from '../scripts/create-plugin.mjs';
import { writeFileIfAbsent } from '../scripts/scaffold-shared.mjs';
import { type BuildPluginResult, type BundlerPort, watchPlugin } from '../src/dev/index.ts';
import { validatePluginManifest } from '../src/plugins/manifest.ts';
import type { ResolvedPlugin } from '../src/plugins/resolver.ts';
import type { PluginServerContext } from '../src/server/context.ts';
import {
  activationExclusion,
  assertActivatable,
  HttpError,
  isProtectedApiPath,
  isRunning,
  PLUGIN_DIST_DIR,
  PluginLifecycleManager,
  type PluginStateRecord,
  PROTECTED_API_PREFIXES,
  pluginApiBase,
  pluginAssetUrl,
  pluginDistAssetPath,
  pluginDistAssetPathFromUrl,
  readAdapterManifestResult,
  readPackageJsonResult,
  readPluginManifestResult,
  resolvePluginOrder,
  toWireErrorResponse,
  wireErrorBody,
} from '../src/server/index.ts';

const TEST_DIR = resolve(fileURLToPath(import.meta.url), '..');
const SDK_ROOT = resolve(TEST_DIR, '..');
const SCRIPTS = join(SDK_ROOT, 'scripts');

function memoryStore() {
  const records = new Map<string, never>();
  return {
    load: (id: string) => records.get(id),
    save: (record: { id: string }) => {
      records.set(record.id, record as never);
    },
    remove: (id: string) => {
      records.delete(id);
    },
  };
}

function stubContext(): PluginServerContext {
  return {
    scopedDb: {
      get: () => undefined,
      set: () => {},
      settings: () => ({}),
      saveSettings: () => {},
    },
  } as never;
}

test('shared manifest reader accepts every plugin and adapter manifest shape', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-manifest-reader-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const pluginFile = join(root, 'plugin-file');
  await mkdir(pluginFile, { recursive: true });
  await writeFile(
    join(pluginFile, 'dirijen.plugin.json'),
    JSON.stringify({
      manifest: { id: 'file-plugin', displayName: 'File Plugin', apiVersion: '*', client: './dist/a.js' },
    }),
  );
  await writeFile(join(pluginFile, 'package.json'), JSON.stringify({ version: '3.4.5' }));
  const pluginFileResult = await readPluginManifestResult(pluginFile);
  assert.equal(pluginFileResult.manifest?.id, 'file-plugin');
  assert.equal(pluginFileResult.manifest?.version, '3.4.5');
  assert.match(pluginFileResult.sourcePath ?? '', /dirijen\.plugin\.json$/);

  const pluginPkg = join(root, 'plugin-pkg');
  await mkdir(pluginPkg, { recursive: true });
  await writeFile(
    join(pluginPkg, 'package.json'),
    JSON.stringify({
      version: '1.2.3',
      dirijen: { id: 'pkg-plugin', displayName: 'Pkg Plugin', apiVersion: '*', styles: './dist/a.css' },
    }),
  );
  const pluginPkgResult = await readPluginManifestResult(pluginPkg);
  assert.equal(pluginPkgResult.manifest?.id, 'pkg-plugin');
  assert.equal(pluginPkgResult.manifest?.version, '1.2.3');
  assert.match(pluginPkgResult.sourcePath ?? '', /package\.json#dirijen$/);

  const adapterFile = join(root, 'adapter-file');
  await mkdir(adapterFile, { recursive: true });
  await writeFile(
    join(adapterFile, 'dirijen.adapter.json'),
    JSON.stringify({
      manifest: {
        id: 'file-adapter',
        displayName: 'File Adapter',
        contractVersion: CONTRACT_VERSION,
        entry: './e.js',
      },
    }),
  );
  assert.equal((await readAdapterManifestResult(adapterFile)).manifest?.id, 'file-adapter');

  const adapterLegacyPkg = join(root, 'adapter-legacy-pkg');
  await mkdir(adapterLegacyPkg, { recursive: true });
  await writeFile(
    join(adapterLegacyPkg, 'package.json'),
    JSON.stringify({
      version: '2.0.0',
      dirijenAdapter: {
        id: 'legacy-adapter',
        displayName: 'Legacy Adapter',
        contractVersion: CONTRACT_VERSION,
        entry: './e.js',
      },
    }),
  );
  const legacyResult = await readAdapterManifestResult(adapterLegacyPkg);
  assert.equal(legacyResult.manifest?.id, 'legacy-adapter');
  assert.equal(legacyResult.pkg?.['version'], '2.0.0');

  const adapterSharedPkg = join(root, 'adapter-shared-pkg');
  await mkdir(adapterSharedPkg, { recursive: true });
  await writeFile(
    join(adapterSharedPkg, 'package.json'),
    JSON.stringify({
      dirijen: {
        id: 'shared-adapter',
        displayName: 'Shared Adapter',
        contractVersion: CONTRACT_VERSION,
        entry: './e.js',
      },
    }),
  );
  assert.equal((await readAdapterManifestResult(adapterSharedPkg)).manifest?.id, 'shared-adapter');

  const invalid = join(root, 'invalid-plugin');
  await mkdir(invalid, { recursive: true });
  await writeFile(
    join(invalid, 'dirijen.plugin.json'),
    JSON.stringify({ id: 'bad id', displayName: '', apiVersion: '' }),
  );
  const invalidResult = await readPluginManifestResult(invalid);
  assert.equal(invalidResult.manifest, null);
  assert.ok(invalidResult.diagnostics.some((diagnostic) => diagnostic.kind === 'schema'));
});

test('watchPlugin resolves package.json#dirijen plugin id through the shared reader', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-watch-pkg-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'pkg-watch',
      version: '0.2.0',
      dirijen: { id: 'pkg-watch', displayName: 'Pkg Watch', apiVersion: '*' },
    }),
  );
  const reloads: Array<{ pluginId: string }> = [];
  const bundler: BundlerPort = {
    async build() {},
    async resolveExportNames() {
      return [];
    },
  };
  const builds: BuildPluginResult[] = [];
  const handle = await watchPlugin({
    root: dir,
    bundler,
    serverUrl: 'http://example.com',
    onBuild: (result) => builds.push(result),
    fileWatcher: { watch: () => ({ close: () => {} }) },
    timers: {
      setTimeout: () => 1,
      clearTimeout: () => {},
    },
    hostReload: {
      async reload(request) {
        reloads.push({ pluginId: request.pluginId });
      },
    },
  });
  await handle.close();
  assert.equal(builds.length, 1);
  assert.deepEqual(reloads, [{ pluginId: 'pkg-watch' }]);
});

test('create-plugin scaffolds outside the monorepo with --dir, package-relative configs, and write-if-absent', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dirijen-plugin-scaffold-phase5-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = join(temp, 'custom-location');
  await mkdir(join(target, 'src'), { recursive: true });
  await writeFile(join(target, 'src', 'server.ts'), 'export const sentinel = true;\n');

  const script = join(SCRIPTS, 'create-plugin.mjs');
  const result = spawnSync('bun', [script, 'My Cool Plugin', '--dir', target], {
    cwd: temp,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);

  const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8')) as {
    name: string;
    dirijen: { id: string; apiVersion: string };
    peerDependencies: Record<string, string>;
  };
  assert.equal(pkg.name, '@dirijen-plugins/my-cool-plugin');
  assert.equal(pkg.dirijen.id, 'my-cool-plugin');
  const webSdkManifest = (await readPackageJsonResult(SDK_ROOT)).pkg;
  assert.equal(pkg.dirijen.apiVersion, `^${CONTRACT_VERSION}.0.0`);
  assert.equal(await readFile(join(target, 'src', 'server.ts'), 'utf8'), 'export const sentinel = true;\n');
  assert.equal(pkg.peerDependencies['@dirijen/web-sdk'], `^${String(webSdkManifest?.['version'])}`);

  for (const relative of ['components.json', '.oxlintrc.json', 'tsconfig.json']) {
    const contents = await readFile(join(target, relative), 'utf8');
    assert.ok(!contents.includes('../../packages'), `${relative} must not point into ../../packages`);
    assert.ok(!contents.includes('../../node_modules'), `${relative} must not point into ../../node_modules`);
    assert.ok(!contents.includes('../../.oxlintrc'), `${relative} must not extend ../../.oxlintrc.json`);
  }
  const components = JSON.parse(await readFile(join(target, 'components.json'), 'utf8')) as {
    tailwind: { css: string };
    aliases: Record<string, string>;
  };
  assert.ok(components.tailwind.css.startsWith('./'));
  assert.ok(Object.values(components.aliases).every((alias) => alias.startsWith('./')));

  // Second run keeps existing files.
  await writeFile(join(target, 'package.json'), JSON.stringify({ sentinel: true }));
  const second = spawnSync('bun', [script, 'My Cool Plugin', '--dir', target], {
    cwd: temp,
    encoding: 'utf8',
  });
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')), { sentinel: true });

  // Fresh scaffold loads through the same manifest validation and lifecycle path as a host plugin.
  const freshTarget = join(temp, 'fresh-plugin');
  const created = spawnSync('bun', [script, 'Fresh Plugin', '--dir', freshTarget], {
    cwd: temp,
    encoding: 'utf8',
  });
  assert.equal(created.status, 0, created.stderr);
  const manifestResult = await readPluginManifestResult(freshTarget);
  assert.ok(manifestResult.manifest);
  assert.deepEqual(validatePluginManifest(manifestResult.manifest), []);
  const resolution = resolvePluginOrder([
    { manifest: manifestResult.manifest, layer: 'user', root: freshTarget, source: 'workspace' },
  ]);
  assert.equal(resolution.errors.length, 0);
  const serverModule = (await import(
    `${pathToFileURL(join(freshTarget, 'src', 'server.ts')).href}?t=${Date.now()}`
  )) as { onLoad(ctx: unknown): Promise<void> };
  const entries = new Map<string, unknown>();
  const ctx = {
    scopedDb: {
      get: (key: string) => entries.get(key),
      set: (key: string, value: unknown) => {
        entries.set(key, value);
      },
      settings: () => ({}),
      saveSettings: () => {},
    },
  };
  const manager = new PluginLifecycleManager(resolution.order, {
    store: memoryStore(),
    contextFor: () => ctx as never,
    loadServerModule: async () => serverModule,
  });
  await manager.boot();
  assert.equal(manager.get('fresh-plugin').status, 'active');
  assert.equal(entries.get('initialized'), true);
});

test('create-adapter derives contract version and workspace versions; dev-adapter reads package.json#dirijen', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dirijen-adapter-scaffold-phase5-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const target = join(temp, 'my-harness');
  const script = join(SCRIPTS, 'create-adapter.mjs');
  const result = spawnSync('bun', [script, 'My Harness', '--dir', target], { cwd: temp, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);

  const manifest = JSON.parse(await readFile(join(target, 'dirijen.adapter.json'), 'utf8')) as {
    id: string;
    contractVersion: number;
    entry: string;
  };
  const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8')) as {
    version: string;
    engines: { bun: string };
    peerDependencies: Record<string, string>;
  };
  const protocolPkg = (await readPackageJsonResult(resolve(SDK_ROOT, '..', 'protocol'))).pkg;
  const platformPkg = (await readPackageJsonResult(resolve(SDK_ROOT, '..', 'platform'))).pkg;
  const webSdkPkg = (await readPackageJsonResult(SDK_ROOT)).pkg;

  assert.equal(manifest.contractVersion, CONTRACT_VERSION);
  assert.equal(pkg.version, APP_VERSION);
  assert.equal(pkg.engines.bun, webSdkPkg?.['engines'] && (webSdkPkg['engines'] as { bun?: string }).bun);
  assert.equal(pkg.peerDependencies['@dirijen/protocol'], `^${String(protocolPkg?.['version'])}`);
  assert.equal(pkg.peerDependencies['@dirijen/platform'], `^${String(platformPkg?.['version'])}`);
  const manifestResult = await readAdapterManifestResult(target);
  assert.equal(manifestResult.manifest?.id, 'my-harness');
  assert.equal(manifestResult.manifest?.contractVersion, CONTRACT_VERSION);

  // dev-adapter.mjs consumes the shared reader, including package.json#dirijen.
  const devRoot = join(temp, 'dev-adapter');
  await mkdir(devRoot, { recursive: true });
  await writeFile(
    join(devRoot, 'package.json'),
    JSON.stringify({
      name: 'dev-pkg-adapter',
      dirijen: {
        id: 'dev-pkg-adapter',
        displayName: 'Dev Pkg Adapter',
        contractVersion: CONTRACT_VERSION,
        entry: './harness.mjs',
      },
    }),
  );
  await writeFile(
    join(devRoot, 'harness.mjs'),
    `export function createAdapter() {
  return { id: 'dev-pkg-adapter', name: 'Dev', capabilities: {}, async *run() {} };
}
`,
  );
  const dev = spawnSync('bun', [join(SCRIPTS, 'dev-adapter.mjs'), devRoot], {
    cwd: temp,
    encoding: 'utf8',
  });
  assert.equal(dev.status, 0, dev.stderr || dev.stdout);
  assert.match(dev.stdout, /dev-pkg-adapter/);
});

test('lifecycle guards cover boot, enable, and registerPlugin with safe mode and requires', async () => {
  const missingRequiresPlugin: ResolvedPlugin = {
    id: 'needs-disabled',
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: '/tmp/needs-disabled',
    source: 'user',
    status: 'ok',
    manifest: {
      id: 'needs-disabled',
      displayName: 'Needs Disabled',
      apiVersion: '*',
      requires: ['dep-off'],
    },
  };
  const depOff: ResolvedPlugin = {
    id: 'dep-off',
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: '/tmp/dep-off',
    source: 'user',
    status: 'ok',
    manifest: { id: 'dep-off', displayName: 'Dep Off', apiVersion: '*' },
  };
  const builtin: ResolvedPlugin = {
    id: 'builtin',
    layer: 'builtin',
    layerRank: 1,
    priority: 0,
    root: '/tmp/builtin',
    source: 'builtin',
    status: 'ok',
    manifest: { id: 'builtin', displayName: 'Builtin', apiVersion: '*' },
  };
  const user: ResolvedPlugin = {
    id: 'user',
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: '/tmp/user',
    source: 'user',
    status: 'ok',
    manifest: { id: 'user', displayName: 'User', apiVersion: '*' },
  };

  const store = {
    load: (id: string) =>
      id === 'dep-off'
        ? {
            id,
            sourceType: 'user',
            sourcePath: '/tmp/dep-off',
            version: '0.0.0',
            enabled: false,
            loadOrder: 0,
            priorityOverride: null,
            grantedCaps: [],
            status: 'disabled' as const,
            lastError: null,
            updatedAt: 0,
          }
        : undefined,
    save: () => {},
    remove: () => {},
  };
  const manager = new PluginLifecycleManager([builtin, depOff, missingRequiresPlugin, user], {
    store,
    contextFor: () => stubContext(),
    loadServerModule: async () => null,
    hostApiVersion: '2.0.0',
  });
  await manager.boot();
  assert.equal(manager.get('builtin').status, 'active');
  assert.equal(manager.get('dep-off').status, 'disabled');
  assert.equal(manager.get('needs-disabled').status, 'error');
  assert.match(manager.get('needs-disabled').lastError ?? '', /requires active plugin 'dep-off'/);
  assert.equal(manager.get('user').status, 'active');

  const safeManager = new PluginLifecycleManager([builtin, user], {
    store: memoryStore(),
    contextFor: () => stubContext(),
    loadServerModule: async () => null,
    hostApiVersion: '2.0.0',
    safeMode: true,
  });
  await safeManager.boot();
  assert.equal(safeManager.get('builtin').status, 'active');
  assert.equal(safeManager.get('user').status, 'disabled');
  await assert.rejects(
    () => safeManager.enable('user'),
    (error: { code?: string; status?: number }) => error.code === 'INVALID_STATE' && error.status === 409,
  );
  assert.equal(safeManager.get('user').status, 'disabled');
  const registeredUser = await safeManager.registerPlugin(user);
  assert.equal(registeredUser.status, 'disabled');

  const normalManager = new PluginLifecycleManager([], {
    store: memoryStore(),
    contextFor: () => stubContext(),
    loadServerModule: async () => null,
    hostApiVersion: '2.0.0',
  });
  const registeredMissing = await normalManager.registerPlugin(missingRequiresPlugin);
  assert.equal(registeredMissing.status, 'error');
  assert.match(registeredMissing.lastError ?? '', /requires active plugin 'dep-off'/);
  await normalManager.registerPlugin(depOff);
  const registeredGood = await normalManager.registerPlugin({
    ...missingRequiresPlugin,
    id: 'needs-enabled',
    manifest: { ...missingRequiresPlugin.manifest, id: 'needs-enabled', requires: ['dep-off'] },
  });
  assert.equal(registeredGood.status, 'active');
  await normalManager.disable('dep-off');
  await assert.rejects(
    () => normalManager.enable('needs-enabled'),
    (error: { code?: string; status?: number }) => error.code === 'INVALID_STATE' && error.status === 409,
  );

  const direct = {
    id: 'direct',
    layer: 'user' as const,
    manifest: { id: 'direct', displayName: 'Direct', apiVersion: '^2.0.0', requires: ['dep'] },
  };
  assert.deepEqual(activationExclusion(direct, { hostApiVersion: '2.0.0', statusOf: () => 'active' }), null);
  assert.equal(activationExclusion(direct, { safeMode: true })?.reason, 'safe_mode');
  assert.equal(
    activationExclusion(direct, { hostApiVersion: '1.0.0', statusOf: () => 'active' })?.reason,
    'api_version',
  );
  assert.equal(
    activationExclusion(direct, { hostApiVersion: '2.0.0', statusOf: () => 'disabled' })?.reason,
    'requires',
  );
  assert.throws(
    () => assertActivatable(direct, { hostApiVersion: '2.0.0', statusOf: () => 'disabled' }),
    /requires active plugin 'dep'/,
  );
  assert.equal(isRunning({ status: 'active' }), true);
  assert.equal(isRunning('disabled'), false);
});

test('boot derives grants from the current manifest instead of stale persisted capabilities', async () => {
  const records = new Map<string, PluginStateRecord>();
  records.set('virtual-browser', {
    id: 'virtual-browser',
    sourceType: 'builtin',
    sourcePath: '/tmp/example-plugin',
    version: '1.0.0',
    enabled: true,
    loadOrder: 0,
    priorityOverride: null,
    grantedCaps: ['ui:contribute', 'wire:override'],
    status: 'active',
    lastError: null,
    updatedAt: 0,
  });
  const store = {
    load: (id: string) => records.get(id),
    save: (record: PluginStateRecord) => {
      records.set(record.id, record);
    },
    remove: (id: string) => {
      records.delete(id);
    },
  };
  const builtinPlugin: ResolvedPlugin = {
    id: 'virtual-browser',
    layer: 'builtin',
    layerRank: 1,
    priority: 100,
    root: '/tmp/example-plugin',
    source: 'builtin',
    status: 'ok',
    manifest: {
      id: 'virtual-browser',
      displayName: 'Virtual Browser',
      apiVersion: '^2.0.0',
      capabilities: ['ui:contribute', 'host:process'],
    },
  };
  const manager = new PluginLifecycleManager([builtinPlugin], {
    store,
    contextFor: () => stubContext(),
    loadServerModule: async () => null,
  });
  assert.deepEqual(manager.get('virtual-browser').grantedCaps, ['ui:contribute', 'host:process']);
  await manager.boot();
  assert.deepEqual(manager.get('virtual-browser').grantedCaps, ['ui:contribute', 'host:process']);
  assert.deepEqual(records.get('virtual-browser')?.grantedCaps, ['ui:contribute', 'host:process']);

  const untrustedPlugin: ResolvedPlugin = {
    ...builtinPlugin,
    id: 'untrusted-host',
    layer: 'user',
    layerRank: 3,
    root: '/tmp/untrusted-host',
    source: 'user',
    manifest: { ...builtinPlugin.manifest, id: 'untrusted-host' },
  };
  const untrustedManager = new PluginLifecycleManager([untrustedPlugin], {
    store: memoryStore(),
    contextFor: () => stubContext(),
    loadServerModule: async () => null,
  });
  assert.deepEqual(untrustedManager.get('untrusted-host').grantedCaps, ['ui:contribute']);
});

test('plugin path helpers, protected route registry, and wire error serializer are canonical', () => {
  assert.equal(pluginApiBase('sample-plugin'), '/api/plugins/sample-plugin');
  assert.equal(pluginApiBase('a/b'), '/api/plugins/a%2Fb');
  assert.equal(PLUGIN_DIST_DIR, 'dist');
  assert.equal(pluginDistAssetPath('./dist/custom/app.js'), 'custom/app.js');
  assert.equal(pluginDistAssetPath('../outside.js'), null);
  assert.equal(pluginAssetUrl('sample', './dist/custom/app.js'), '/api/plugins/sample/assets/custom/app.js');
  assert.equal(pluginAssetUrl('sample', './build/app.js'), null);
  assert.equal(
    pluginDistAssetPathFromUrl('sample', '/api/plugins/sample/assets/custom/app.js'),
    'custom/app.js',
  );
  assert.ok(PROTECTED_API_PREFIXES.some((prefix) => prefix === '/api/coordination'));
  assert.equal(isProtectedApiPath('/api/coordination/runs'), true);
  assert.equal(isProtectedApiPath('/api/plugins/other', 'mine'), true);
  assert.equal(isProtectedApiPath('/api/plugins/mine', 'mine'), false);
  assert.equal(isProtectedApiPath('/api/plugins/mine/route', 'mine'), false);

  assert.equal(toWireErrorResponse(new HttpError(502, 'PLUGIN_FAILED', 'failed')).status, 502);
  assert.deepEqual(wireErrorBody(new HttpError(409, 'CONFLICT', 'busy', 'later')), {
    error: { code: 'CONFLICT', message: 'busy', hint: 'later' },
  });
  assert.deepEqual(toWireErrorResponse(new Error('secret')), {
    status: 500,
    body: { error: { code: 'INTERNAL', message: 'internal server error' } },
  });
});

test('write-if-absent treats only true absence as creatable and never follows a dangling symlink', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dirijen-create-plugin-absence-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const externalTarget = join(temp, 'external-created-by-symlink');
  const dangling = join(temp, 'dangling-target');
  await symlink(externalTarget, dangling);

  assert.equal(await writeFileIfAbsent(dangling, 'must-not-cross-the-link'), false);
  await assert.rejects(
    readFile(externalTarget, 'utf8'),
    (error: { code?: string }) => error.code === 'ENOENT',
  );

  const fresh = join(temp, 'fresh-file');
  assert.equal(await writeFileIfAbsent(fresh, 'synthetic contents'), true);
  assert.equal(await writeFileIfAbsent(fresh, 'must-not-replace'), false);
  assert.equal(await readFile(fresh, 'utf8'), 'synthetic contents');
});

test('create-plugin prevalidates staged metadata before atomic new-target promotion', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dirijen-create-plugin-atomic-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const invalidTemplate = join(temp, 'invalid-template');
  await mkdir(invalidTemplate, { recursive: true });
  await writeFile(
    join(invalidTemplate, 'package.json.tmpl'),
    JSON.stringify({
      name: '@dirijen-plugins/{{id}}',
      version: '0.0.0',
      dirijen: { id: 'different-plugin', displayName: 'Different Plugin', apiVersion: '{{apiVersion}}' },
    }),
  );
  const sentinel = join(temp, 'outside-sentinel');
  await writeFile(sentinel, 'preserve me');
  const target = join(temp, 'invalid-target');

  await assert.rejects(
    scaffoldPlugin({
      rawName: 'Synthetic Plugin',
      explicitDir: target,
      template: invalidTemplate,
      log: () => {},
    }),
    /invalid plugin manifest/,
  );
  await assert.rejects(stat(target), (error: { code?: string }) => error.code === 'ENOENT');
  assert.equal(await readFile(sentinel, 'utf8'), 'preserve me');
  assert.equal(
    (await readdir(temp)).some((entry) => entry.startsWith('.invalid-target.scaffold-')),
    false,
    'failed staging cleans only its exact temporary directory',
  );

  const created = await scaffoldPlugin({ rawName: 'Synthetic Plugin', explicitDir: target, log: () => {} });
  assert.equal(created.created, true);
  const result = await readPluginManifestResult(target);
  assert.equal(result.manifest?.id, 'synthetic-plugin');
  assert.equal(await readFile(sentinel, 'utf8'), 'preserve me');
  assert.equal(
    (await readdir(temp)).some((entry) => entry.startsWith('.invalid-target.scaffold-')),
    false,
  );
});
