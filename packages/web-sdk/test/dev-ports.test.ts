import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveSdkPackageJson } from '../src/dev/bundler.ts';
import {
  type BuildPluginResult,
  type BundleRequest,
  type BundlerPort,
  buildPlugin,
  type CompilePluginStylesInput,
  createBunBundler,
  createDefaultStyleCompiler,
  createFetchHostReloadPort,
  type DevLogger,
  type FileWatcherPort,
  type HostReloadPort,
  type HostReloadRequest,
  type ModuleLoaderPort,
  runPluginBuild,
  type StyleCompilerPort,
  type TimerPort,
  watchPlugin,
} from '../src/dev/index.ts';
import { wrapPluginLayer } from '../src/shared/plugin-css-layer.ts';

test('buildPlugin uses injected bundler and style compiler ports', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-dev-ports-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src/server.ts'), 'export function onStart() {}\n');
  await writeFile(join(dir, 'src/client.tsx'), 'export const widget = 1;\n');
  await writeFile(join(dir, 'src/styles.css'), '.custom { color: red; }\n');

  const requests: BundleRequest[] = [];
  const bundler: BundlerPort = {
    async build(request) {
      requests.push(request);
      await writeFile(request.outfile, '// built by fake bundler\n');
    },
    async resolveExportNames() {
      return ['Widget'];
    },
  };
  const styleInputs: CompilePluginStylesInput[] = [];
  const styleCompiler: StyleCompilerPort = {
    async compile(input) {
      styleInputs.push(input);
      return `@layer dirijen-plugins {\n${input.rawStyles.trim()}\n}`;
    },
  };

  const result = await buildPlugin({ root: dir, bundler, styleCompiler });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.files, ['server.js', 'client.js', 'styles.css']);
  assert.deepEqual(
    requests.map((request) => request.target),
    ['bun', 'browser'],
  );
  assert.equal(styleInputs.length, 1);
  assert.equal(styleInputs[0]?.hasClient, true);
  assert.equal(styleInputs[0]?.hasStylesFile, true);
  assert.match(styleInputs[0]?.rawStyles ?? '', /\.custom/);
  assert.match(await readFile(join(dir, 'dist/styles.css'), 'utf8'), /@layer dirijen-plugins/);

  assert.equal(wrapPluginLayer('.x{}'), '@layer dirijen-plugins {\n.x{}\n}');
  assert.equal(
    wrapPluginLayer('@import "a.css";\n.x{}'),
    '@import "a.css" layer(dirijen-plugins);\n@layer dirijen-plugins {\n.x{}\n}',
  );

  // Default compiler pure fallback: no Tailwind dependency when there is no client bundle.
  const compiler = createDefaultStyleCompiler();
  const fallback = await compiler.compile({
    root: dir,
    clientEntry: join(dir, 'src/client.tsx'),
    stylesEntry: join(dir, 'src/styles.css'),
    hasClient: false,
    hasStylesFile: true,
    rawStyles: '.only { display: block; }\n',
  });
  assert.match(fallback ?? '', /@layer dirijen-plugins/);
  const omitted = await compiler.compile({
    root: dir,
    clientEntry: join(dir, 'src/client.tsx'),
    stylesEntry: join(dir, 'src/styles.css'),
    hasClient: false,
    hasStylesFile: false,
    rawStyles: '',
  });
  assert.equal(omitted, null);
});

test('watchPlugin uses injected watcher, timers, and host reload ports', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-dev-ports-watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(
    join(dir, 'dirijen.plugin.json'),
    JSON.stringify({ id: 'test-plug', displayName: 'Test', apiVersion: '1.0.0' }),
  );

  const watcherDirs: string[] = [];
  let onChange: (() => void) | undefined;
  let watcherClosed = false;
  const fileWatcher: FileWatcherPort = {
    watch(directory, callback) {
      watcherDirs.push(directory);
      onChange = callback;
      return {
        close() {
          watcherClosed = true;
        },
      };
    },
  };
  const scheduled: { callback: () => void; ms: number; handle: number }[] = [];
  const cleared: unknown[] = [];
  let nextHandle = 1;
  const timers: TimerPort = {
    setTimeout(callback, ms) {
      const handle = nextHandle;
      nextHandle += 1;
      scheduled.push({ callback, ms, handle });
      return handle;
    },
    clearTimeout(handle) {
      cleared.push(handle);
    },
  };
  const reloads: HostReloadRequest[] = [];
  let reloadError: Error | undefined;
  const hostReload: HostReloadPort = {
    async reload(request) {
      reloads.push(request);
      if (reloadError !== undefined) throw reloadError;
    },
  };
  const builds: BuildPluginResult[] = [];
  const bundler: BundlerPort = {
    async build() {},
    async resolveExportNames() {
      return [];
    },
  };

  const handle = await watchPlugin({
    root: dir,
    bundler,
    serverUrl: 'http://localhost:8788/',
    onBuild: (result) => builds.push(result),
    fileWatcher,
    timers,
    hostReload,
    debounceMs: 50,
  });

  assert.deepEqual(builds.length, 1);
  assert.deepEqual(watcherDirs, [join(dir, 'src')]);
  assert.deepEqual(reloads, [{ serverUrl: 'http://localhost:8788/', pluginId: 'test-plug' }]);

  onChange?.();
  onChange?.();
  assert.equal(scheduled.length, 2);
  assert.deepEqual(cleared, [1]);
  assert.equal(scheduled[1]?.ms, 50);

  const latest = scheduled[1];
  assert.ok(latest);
  latest.callback();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(builds.length, 2);
  assert.equal(reloads.length, 2);

  reloadError = new Error('host down');
  onChange?.();
  scheduled.at(-1)?.callback();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(builds.length, 3);
  assert.equal(reloads.length, 3);

  onChange?.();
  const pendingHandle = scheduled.at(-1)?.handle;
  await handle.close();
  assert.equal(watcherClosed, true);
  assert.ok(cleared.includes(pendingHandle));
});

test('runPluginBuild uses injected logger, exit, and build ports', async () => {
  const infos: string[] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const logger: DevLogger = {
    debug() {},
    info(message) {
      infos.push(message);
    },
    warn() {},
    error(message) {
      errors.push(message);
    },
  };
  const buildRoots: (string | undefined)[] = [];
  await runPluginBuild('file:///workspace/plugins/demo/build.mjs', {
    logger,
    exit: (code) => exits.push(code),
    build: async (options) => {
      buildRoots.push(options.root);
      return { ok: true, outDir: '/workspace/plugins/demo/dist', files: ['client.js'] };
    },
  });
  assert.deepEqual(buildRoots, ['/workspace/plugins/demo']);
  assert.deepEqual(infos, ['built demo: client.js']);
  assert.deepEqual(errors, []);
  assert.deepEqual(exits, []);

  await runPluginBuild('file:///workspace/plugins/broken/build.mjs', {
    logger,
    exit: (code) => exits.push(code),
    build: async () => ({ ok: false, outDir: '/workspace/plugins/broken/dist', files: [], error: 'boom' }),
  });
  assert.deepEqual(errors, ['boom']);
  assert.deepEqual(exits, [1]);
});

test('module loader and host reload ports are injectable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-dev-ports-module-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pkgPath = join(dir, 'package.json');
  await writeFile(pkgPath, JSON.stringify({ name: '@dirijen/web-sdk', exports: { '.': './src/index.ts' } }));

  const resolvedFrom: string[] = [];
  const loader: ModuleLoaderPort = {
    resolve(specifier, from) {
      resolvedFrom.push(`${specifier}@${from}`);
      if (specifier === '@dirijen/web-sdk/package.json') return pkgPath;
      throw new Error('not resolved');
    },
    load(specifier) {
      if (specifier === 'react') return { default: {}, Widget: {}, __esModule: true, useState: {} };
      throw new Error('not loaded');
    },
  };
  const sdk = resolveSdkPackageJson('/workspace/plugin', undefined, loader);
  assert.deepEqual(sdk, { pkgDir: dir, exportsMap: { '.': './src/index.ts' } });
  assert.ok(resolvedFrom.some((entry) => entry.startsWith('@dirijen/web-sdk/package.json@')));

  const fakeBun = {
    async build() {
      return { success: true };
    },
  };
  const bundler = createBunBundler(fakeBun, loader);
  assert.deepEqual(await bundler.resolveExportNames('react', '/workspace/plugin'), ['Widget', 'useState']);

  const calls: { url: string; method: string | undefined }[] = [];
  const hostReload = createFetchHostReloadPort(async (input, init) => {
    calls.push({ url: String(input), method: init?.method });
    return new Response(null, { status: 204 });
  });
  await hostReload.reload({ serverUrl: 'http://localhost:8788///', pluginId: 'plug id' });
  assert.deepEqual(calls, [{ url: 'http://localhost:8788/api/plugins/plug%20id/reload', method: 'POST' }]);
});
