import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  buildPlugin,
  createBunBundler,
  createDefaultBundler,
  deriveBrowserSdkSpecifiers,
  resolveSdkPackageJson,
  resolveTailwindCompileDeps,
  watchPlugin,
} from '../src/dev/bundler.ts';
import { lintPluginUi, tryLoadTypeScript } from '../src/dev/ui-linter.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import {
  PluginLifecycleManager,
  type PluginLifecycleStore,
  type PluginStateRecord,
} from '../src/plugins/lifecycle.ts';
import {
  assertTransition,
  type ResolvedPlugin,
  satisfiesApiVersion,
} from '../src/plugins/lifecycle-types.ts';
import {
  type DiscoveredPlugin,
  defineDirijenPlugin,
  hasGrantedCapability,
  validatePluginManifest,
} from '../src/plugins/manifest.ts';
import { resolvePluginOrder } from '../src/plugins/resolver.ts';
import { fcParams } from './setup-fc.ts';

function makeDiscovered(
  id: string,
  opts: Partial<DiscoveredPlugin['manifest']> & {
    layer?: DiscoveredPlugin['layer'];
    source?: DiscoveredPlugin['source'];
    priority?: number;
  } = {},
): DiscoveredPlugin {
  return {
    layer: opts.layer ?? 'user',
    root: `/workspace/plugins/${id}`,
    source: opts.source ?? 'user',
    manifest: defineDirijenPlugin({
      id,
      displayName: id,
      apiVersion: '1.0.0',
      ...opts,
    }),
  };
}

function makeMemoryStateStore(): PluginLifecycleStore {
  const rows = new Map<string, PluginStateRecord>();
  return {
    load: (id) => rows.get(id) ?? null,
    save: (row) => {
      rows.set(row.id, row);
    },
    remove: (id) => {
      rows.delete(id);
    },
  };
}

test('display/registry & plugins/manifest: snapshot increments and capability aliases', () => {
  const adapter = createDisplayAdapter();
  const v0 = adapter.getSnapshot();
  const stop = adapter.register({ id: 't1', priority: 1, translate: () => null });
  assert.equal(adapter.getSnapshot(), v0 + 1);
  stop();

  assert.equal(hasGrantedCapability(['ui:slots'], 'ui:contribute'), true);
  assert.equal(hasGrantedCapability(['ui:contribute'], 'commands:register'), true);
  assert.equal(hasGrantedCapability([], 'wire:routes'), false);

  const probs = validatePluginManifest({
    id: 'p1',
    displayName: 'P1',
    apiVersion: '1.0.0',
    capabilities: 'not-array',
    settingsSchema: { type: 'boolean' },
  });
  assert.ok(probs.some((p) => p.includes('capabilities')));
  assert.ok(probs.some((p) => p.includes('settingsSchema')));
});

test('plugins/lifecycle-types & plugins/resolver: semver ranges, transitions, quarantine, and cycle detection', async () => {
  assert.throws(() => assertTransition('disabled', 'active', 'p1'), /cannot move/);
  assert.equal(satisfiesApiVersion('^1.2.3', '1.9.0'), true);
  assert.equal(satisfiesApiVersion('^1.2.3', '1.2.2'), false);
  assert.equal(satisfiesApiVersion('^0.2.3', '0.2.9'), true);
  assert.equal(satisfiesApiVersion('^0.2.3', '0.3.0'), false);
  assert.equal(satisfiesApiVersion('^0.0.3', '0.0.3'), true);
  assert.equal(satisfiesApiVersion('^0.0.3', '0.0.4'), false);
  assert.equal(satisfiesApiVersion('~1.2.3', '1.2.9'), true);
  assert.equal(satisfiesApiVersion('~1.2.3', '1.3.0'), false);
  assert.equal(satisfiesApiVersion('>=1.2.0', '2.0.0'), true);
  assert.equal(satisfiesApiVersion('1.2.3', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('1.2.3', 'not-semver'), true);
  assert.equal(satisfiesApiVersion('unparsed-range', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('^2', '1.2.3'), false);
  assert.equal(satisfiesApiVersion('^2.0.0', '2.1.0'), true);
  assert.equal(satisfiesApiVersion('>=1.0.0 <2.0.0', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('>=1.0.0 <2.0.0', '2.0.0'), false);
  assert.equal(satisfiesApiVersion('>=1.2.0 <1.3.0', '1.4.0'), false);
  assert.equal(satisfiesApiVersion('*', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('', '1.2.3'), true);
  assert.equal(satisfiesApiVersion('^1.0.0', undefined), true);
  assert.equal(satisfiesApiVersion(undefined, '1.2.3'), true);
  assert.equal(satisfiesApiVersion('^1.2.3', ''), true);

  // Ordering with after/before, transitive missing requires, and cycle detection
  const quarantined: string[] = [];
  const res = resolvePluginOrder(
    [
      makeDiscovered('b', { before: ['c'], priority: 1 }),
      makeDiscovered('a', { layer: 'builtin', source: 'builtin', priority: 10 }),
      makeDiscovered('c', { after: ['a', 'missing-soft'], priority: 1 }),
      makeDiscovered('bad-root', { requires: ['no-such'] }),
      makeDiscovered('bad-child', { requires: ['bad-root'] }),
      makeDiscovered('cyc-leaf', { after: ['cyc-a'] }),
      makeDiscovered('cyc-a', { after: ['cyc-b'] }),
      makeDiscovered('cyc-b', { after: ['cyc-a'] }),
    ],
    {
      onQuarantine: (p, reason) => quarantined.push(`${p.id}:${reason}`),
    },
  );
  assert.deepEqual(
    res.order.map((p) => p.id),
    ['a', 'b', 'c'],
  );
  assert.equal(res.errors.length, 5);
  // Also trigger cycle-free residual fallback when only leaf edges lead to dead-ends? Wait: ensure findCyclePath finds cyc-a -> cyc-b
  const cycOnly = resolvePluginOrder([
    makeDiscovered('x1', { after: ['x2'] }),
    makeDiscovered('x2', { after: ['x1'] }),
  ]);
  assert.ok(cycOnly.errors[0]?.cycle?.includes('->'));
  // Insertion into non-empty ready queue (resolver.ts:247)
  const readySort = resolvePluginOrder([
    makeDiscovered('r1', { priority: 10 }),
    makeDiscovered('r2', { priority: 5 }),
    makeDiscovered('child1', { requires: ['r1'], priority: 1 }),
  ]);
  assert.deepEqual(
    readySort.order.map((p) => p.id),
    ['r1', 'r2', 'child1'],
  );
  assert.ok(quarantined.some((q) => q.startsWith('bad-child:')));
  assert.ok(quarantined.some((q) => q.includes('cyc-a:')));

  await fc.assert(
    fc.property(
      fc.uniqueArray(fc.stringMatching(/^[a-z]{1,4}\d$/), { minLength: 1, maxLength: 6 }),
      (ids) => {
        // DAG edges always point from lower index to higher index -> strictly topological order
        const items = ids.map((id, i) =>
          makeDiscovered(id, {
            requires: i > 0 ? [ids[i - 1]!] : [],
            priority: ids.length - i,
          }),
        );
        const out = resolvePluginOrder([...items].reverse());
        assert.equal(out.errors.length, 0);
        const pos = new Map(out.order.map((p, idx) => [p.id, idx]));
        for (let i = 1; i < ids.length; i += 1) {
          assert.ok((pos.get(ids[i - 1]!) ?? 99) < (pos.get(ids[i]!) ?? -1));
        }
      },
    ),
    fcParams,
  );
});

test('plugins/lifecycle: full PluginLifecycleManager CRUD, settings, reorder, remove, stop error, shutdown', async () => {
  const store = makeMemoryStateStore();
  const logs: string[] = [];
  let stopDisposeCount = 0;
  let updatedSettingsCount = 0;

  const basePlugins: ResolvedPlugin[] = [
    {
      id: 'alpha',
      layer: 'user',
      layerRank: 3,
      priority: 1,
      status: 'ok',
      root: '/w/plugins/alpha',
      source: 'user',
      manifest: defineDirijenPlugin({
        id: 'alpha',
        displayName: 'Alpha',
        apiVersion: '1.0.0',
        client: 'dist/client.js',
        styles: 'dist/styles.css',
        settingsSchema: {
          type: 'object',
          properties: { threshold: { type: 'number', default: 5 } },
        },
      }),
    },
    {
      id: 'beta',
      layer: 'user',
      layerRank: 3,
      priority: 2,
      status: 'ok',
      root: '/w/plugins/beta',
      source: 'user',
      manifest: defineDirijenPlugin({
        id: 'beta',
        displayName: 'Beta',
        apiVersion: '1.0.0',
      }),
    },
  ];

  const mgr = new PluginLifecycleManager(basePlugins, {
    hostApiVersion: '1.0.0',
    store,
    contextFor: (id) =>
      ({
        scopedDb: {
          _s: {} as Record<string, unknown>,
          settings() {
            return this._s;
          },
          saveSettings(v: Record<string, unknown>) {
            this._s = v;
          },
        },
        pluginId: id,
      }) as never,
    loadServerModule: async (p) => ({
      async onStart(ctx) {
        mgr.onDispose(p.id, () => {
          stopDisposeCount += 1;
        });
        mgr.onDispose(p.id, () => {
          throw new Error('dispose boom');
        });
        void ctx;
      },
      async onSettingsChange() {
        throw new Error('settings callback threw');
      },
      async onStop() {
        throw new Error('onStop threw');
      },
    }),
    onSettingsUpdated: () => {
      updatedSettingsCount += 1;
    },
    log: (level, msg) => logs.push(`${level}:${msg}`),
  });

  await mgr.boot();
  assert.equal(mgr.get('alpha').id, 'alpha');
  assert.equal(mgr.activeClientPlugins().length, 1);

  assert.throws(() => mgr.updateSettings('alpha', { threshold: 'bad' }), /must be of type number/);
  mgr.updateSettings('alpha', { threshold: 10 });
  assert.equal(updatedSettingsCount, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(logs.some((l) => l.includes('onSettingsChange threw')));

  // Re-registering an active plugin stops the previous one cleanly
  await mgr.registerPlugin(basePlugins[0]!, { enable: true });
  assert.ok(stopDisposeCount >= 1);

  // Disabled and bad apiVersion registerPlugin
  await mgr.registerPlugin({ ...basePlugins[1]!, id: 'gamma' }, { enable: false });
  assert.equal(mgr.get('gamma').status, 'disabled');
  await mgr.registerPlugin(
    {
      ...basePlugins[1]!,
      id: 'old-api',
      manifest: { ...basePlugins[1]!.manifest, id: 'old-api', apiVersion: '^9.0.0' },
    },
    { enable: true },
  );
  assert.equal(mgr.get('old-api').status, 'error');

  // Safe mode skips non-builtin registerPlugin
  const safeMgr = new PluginLifecycleManager([], {
    hostApiVersion: '1.0.0',
    safeMode: true,
    store: makeMemoryStateStore(),
    contextFor: () => ({ scopedDb: { settings: () => ({}), saveSettings() {} } }) as never,
    loadServerModule: async () => null,
  });
  const safeSnap = await safeMgr.registerPlugin(basePlugins[0]!);
  assert.equal(safeSnap.status, 'disabled');

  const reordered = mgr.reorder(['beta', 'gamma']);
  assert.equal(reordered[0]?.id, 'beta');

  await mgr.disable('beta');
  await mgr.disable('beta');
  await mgr.enable('gamma');
  await mgr.remove('beta');
  await mgr.remove('missing-id');
  await mgr.shutdown();
  assert.ok(logs.some((l) => l.includes('onStop threw')));
});

test('dev/ui-linter & dev/bundler: TS AST, regex fallback, Bun bundler, Tailwind, and watchPlugin', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-dev-cov-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.ok(deriveBrowserSdkSpecifiers('/nonexistent/package.json').includes('@dirijen/web-sdk'));
  assert.equal(resolveTailwindCompileDeps(dir, []), null);
  assert.equal(tryLoadTypeScript(dir, [join(dir, 'nope.json')]), null);

  await mkdir(join(dir, 'src/components/ui'), { recursive: true });
  await writeFile(
    join(dir, 'src/bad.tsx'),
    [
      "import { Home } from 'lucide-react';",
      "import { Heart } from '@heroicons/react/24/outline';",
      'export function Bad() {',
      '  return (',
      '    <div role="alert" className="#ff00ff" style={cn("#123")}>',
      '      <button type="button" />',
      '      <svg />',
      '    </div>',
      '  );',
      '}',
    ].join('\n'),
  );
  await writeFile(join(dir, 'src/components/ui/card.tsx'), 'export const C = () => <div />;');

  const astLint = lintPluginUi({ root: dir });
  assert.equal(astLint.ok, false);
  const rules = new Set(astLint.violations.map((v) => v.rule));
  assert.ok(rules.has('shadcn/icon-library'));
  assert.ok(rules.has('shadcn/no-raw-primitive'));
  assert.ok(rules.has('shadcn/use-alert-primitive'));
  assert.ok(rules.has('shadcn/no-raw-svg-icon'));
  assert.ok(rules.has('shadcn/no-hardcoded-color'));
  assert.ok(rules.has('shadcn/primitive-cn'));
  assert.ok(rules.has('shadcn/primitive-data-slot'));

  // Missing directory & non-dir src (walkPluginTsFiles catch) use default candidate list cleanly & regex fallback covers regex rules
  assert.equal(lintPluginUi({ root: join(dir, 'missing-dir') }).ok, true);
  const fileSrcDir = join(dir, 'file-src-plug');
  await mkdir(fileSrcDir, { recursive: true });
  await writeFile(join(fileSrcDir, 'src'), 'not-a-directory');
  assert.equal(lintPluginUi({ root: fileSrcDir }).ok, true);
  // Calling lintPluginUi with a string path & non-existent root skips TS when empty
  assert.equal(lintPluginUi(join(dir, 'missing-dir-str')).ok, true);
  assert.equal(lintPluginUi({ root: dir, files: ['src/bad.tsx'] }).ok, false);
  const regexLint = lintPluginUi({ root: dir, disableTypeScriptAst: true });
  assert.equal(regexLint.ok, false);
  assert.ok(regexLint.violations.some((v) => v.rule === 'shadcn/no-raw-svg-icon'));

  // Bun bundler & phosphor icon relative shim & hooks subpath resolution
  const pluginDir = join(dir, 'plug');
  await mkdir(join(pluginDir, 'src'), { recursive: true });
  await mkdir(join(pluginDir, 'node_modules/@phosphor-icons/react'), { recursive: true });
  await writeFile(
    join(pluginDir, 'node_modules/@phosphor-icons/react/index.js'),
    "export { IconContext } from './context.js';\n",
  );
  await writeFile(
    join(pluginDir, 'node_modules/@phosphor-icons/react/context.js'),
    'export const IconContext = {};\n',
  );
  await writeFile(join(pluginDir, 'package.json'), JSON.stringify({ name: 'test-plug' }));
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({ id: 'test-plug', displayName: 'Test', apiVersion: '1.0.0' }),
  );
  await writeFile(
    join(pluginDir, 'src/client.tsx'),
    [
      "import { IconContext } from '@phosphor-icons/react';",
      "import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';",
      'export function Main() { void IconContext; return String(useCompactViewport); }',
    ].join('\n'),
  );
  await writeFile(join(pluginDir, 'src/styles.css'), '@import "tailwindcss";\n.demo { color: inherit; }\n');

  const bunBundler = createBunBundler();
  assert.throws(() => resolveSdkPackageJson(pluginDir, ['/nonexistent/pkg.json']), /Could not locate/);
  assert.ok(
    (
      await bunBundler.resolveExportNames('@dirijen/web-sdk/client/hooks/use-compact-viewport', pluginDir)
    ).includes('useCompactViewport'),
  );
  assert.deepEqual(await bunBundler.resolveExportNames('@dirijen/web-sdk/no-such-path', pluginDir), []);
  assert.deepEqual(await bunBundler.resolveExportNames('@phosphor-icons/react/lib/context', pluginDir), [
    'IconContext',
  ]);
  assert.ok((await bunBundler.resolveExportNames('valibot', pluginDir)).length > 0);
  await bunBundler.build({
    entry: join(pluginDir, 'src/client.tsx'),
    outfile: join(dir, 'bun-split/client.js'),
    target: 'browser',
    splitting: true,
    sourcemap: true,
    minify: true,
    external: ['@phosphor-icons/react', '@dirijen/web-sdk/*'],
    define: { __TEST_FLAG__: 'true' },
  });
  const pluginRes = await buildPlugin({ root: pluginDir, bundler: bunBundler });
  assert.equal(pluginRes.ok, true, pluginRes.error);

  // Client with NO styles.css and NO Tailwind utility classes skips emitting empty styles.css (bundler.ts:497)
  const noCssDir = join(dir, 'no-css');
  await mkdir(join(noCssDir, 'src'), { recursive: true });
  await writeFile(join(noCssDir, 'src/client.tsx'), 'export const x = 1;\n');
  const noCssRes = await buildPlugin({ root: noCssDir, bundler: bunBundler });
  assert.equal(noCssRes.ok, true);
  assert.deepEqual(noCssRes.files, ['client.js']);

  // Also test styles.css-only build (hasClient: false)
  const cssOnlyDir = join(dir, 'css-only');
  await mkdir(join(cssOnlyDir, 'src'), { recursive: true });
  await writeFile(join(cssOnlyDir, 'src/styles.css'), '.only { padding: 4px; }\n');
  const cssRes = await buildPlugin({ root: cssOnlyDir, bundler: bunBundler });
  assert.equal(cssRes.ok, true);
  assert.match(await readFile(join(cssOnlyDir, 'dist/styles.css'), 'utf8'), /@layer dirijen-plugins/);

  // createBunBundler & createDefaultBundler error / splitting paths
  const failingBun = createBunBundler({
    async build() {
      return { success: false, logs: [{ message: 'mock bun fail' }] };
    },
  });
  await assert.rejects(
    () =>
      failingBun.build({
        entry: 'a.ts',
        outfile: join(dir, 'o/a.js'),
        target: 'browser',
        splitting: true,
        sourcemap: 'inline',
      }),
    /mock bun fail/,
  );
  assert.throws(() => createBunBundler(null), /unavailable/);
  const defBundler = await createDefaultBundler();
  assert.equal(typeof defBundler.build, 'function');
  await assert.rejects(() => createDefaultBundler(null), /unavailable/);

  const badFactoryRes = await buildPlugin({
    root: cssOnlyDir,
    bundlerFactory: async () => {
      throw new Error('factory fail');
    },
  });
  assert.equal(badFactoryRes.ok, false);
  assert.match(badFactoryRes.error ?? '', /factory fail/);

  // watchPlugin builds initially, handles file changes, reload fetch, and closes cleanly
  const reloadCalls: string[] = [];
  const realFetch = globalThis.fetch;
  let rejectReload = false;
  globalThis.fetch = (async (url: string | URL | Request) => {
    reloadCalls.push(String(url));
    if (rejectReload) throw new Error('reload net down');
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  try {
    const builds: number[] = [];
    const watcher = await watchPlugin({
      root: pluginDir,
      bundler: bunBundler,
      serverUrl: 'http://localhost:9999/',
      onBuild: () => builds.push(1),
    });
    await writeFile(join(pluginDir, 'src/styles.css'), '.demo { opacity: 1; }\n');
    await new Promise((r) => setTimeout(r, 220));
    rejectReload = true;
    const watcherReject = await watchPlugin({
      root: pluginDir,
      bundler: bunBundler,
      serverUrl: 'http://localhost:9999/',
      pluginId: 'test-plug',
    });
    await new Promise((r) => setTimeout(r, 20));
    await watcherReject.close();
    await watcher.close();
    assert.ok(builds.length >= 1);
    assert.ok(reloadCalls.some((u) => u.includes('/api/plugins/test-plug/reload')));

    // Malformed dirijen.plugin.json & buildPlugin catching non-Error throw + fs.watch debounce
    await writeFile(join(pluginDir, 'dirijen.plugin.json'), '{malformed');
    const watcherBad = await watchPlugin({
      root: pluginDir,
      bundler: bunBundler,
      serverUrl: 'http://localhost:9999',
    });
    await writeFile(join(pluginDir, 'src/client.tsx'), 'export const x = 2;\n');
    await writeFile(join(pluginDir, 'src/client.tsx'), 'export const x = 3;\n');
    await new Promise((r) => setTimeout(r, 200));
    await watcherBad.close();

    const nonErrBuild = await buildPlugin({
      root: pluginDir,
      bundler: {
        async build() {
          throw 'string-error';
        },
        async resolveExportNames() {
          return [];
        },
      },
    });
    assert.equal(nonErrBuild.ok, false);
    assert.equal(nonErrBuild.error, 'string-error');
  } finally {
    globalThis.fetch = realFetch;
  }
});
