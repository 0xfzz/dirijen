import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type BuildPluginResult,
  type BundlerPlugin,
  type BundlerPort,
  buildPlugin,
  deriveBrowserSdkSpecifiers,
  deriveHostModuleConfigFromPackage,
  HOST_MODULE_GLOBAL,
  HOST_MODULE_POLICY,
  hostModuleAliasRules,
  hostModuleShimFilterSource,
  isBrowserHostSpecifier,
  resolveHostModuleConfig,
  WEB_SDK_PACKAGE_NAME,
} from '../src/dev/index.ts';

const PACKAGE_JSON_URL = new URL('../package.json', import.meta.url);

async function readSdkPackageJson(): Promise<{ exports: Record<string, unknown> }> {
  return JSON.parse(await readFile(PACKAGE_JSON_URL, 'utf8')) as {
    exports: Record<string, unknown>;
  };
}

function expectedBrowserSdkSpecifiers(exportsMap: Record<string, unknown>): string[] {
  return Object.keys(exportsMap)
    .filter((key) => key !== './server' && key !== './dev' && !key.endsWith('.css') && !key.includes('*'))
    .map((key) => (key === '.' ? WEB_SDK_PACKAGE_NAME : `${WEB_SDK_PACKAGE_NAME}/${key.slice(2)}`));
}

test('derived host modules match package.json exports and fallback selection', async () => {
  const pkg = await readSdkPackageJson();
  const expected = expectedBrowserSdkSpecifiers(pkg.exports);
  const config = resolveHostModuleConfig();

  assert.deepEqual(config.sdkBrowserSpecifiers, expected);
  assert.deepEqual(deriveBrowserSdkSpecifiers(), expected);
  // Missing explicit manifest path falls back to the SDK manifest next to this module.
  assert.deepEqual(deriveBrowserSdkSpecifiers('/nonexistent/package.json'), expected);

  // Regression: the old closed fallback list omitted the package's ./adapters export.
  assert.ok(config.sdkBrowserSpecifiers.includes(`${WEB_SDK_PACKAGE_NAME}/adapters`));
  assert.ok(!config.sdkBrowserSpecifiers.includes(`${WEB_SDK_PACKAGE_NAME}/server`));
  assert.ok(!config.sdkBrowserSpecifiers.includes(`${WEB_SDK_PACKAGE_NAME}/dev`));
  assert.ok(!config.sdkBrowserSpecifiers.some((specifier) => specifier.endsWith('.css')));
  assert.ok(!config.sdkBrowserSpecifiers.some((specifier) => specifier.includes('*')));

  assert.deepEqual(config.sdkServerSpecifiers, [`${WEB_SDK_PACKAGE_NAME}/server`]);
  assert.deepEqual(config.sdkBrowserPatterns, [`${WEB_SDK_PACKAGE_NAME}/client/hooks/*`]);
  assert.ok(config.externalSpecifiers.includes(`${WEB_SDK_PACKAGE_NAME}/adapters`));
  assert.ok(config.externalSpecifiers.includes('react'));
  assert.ok(config.externalSpecifiers.includes('@phosphor-icons/react/lib/context'));
});

test('host shim filter and aliases are generated from the declarative config', async () => {
  const config = resolveHostModuleConfig();
  const filter = new RegExp(hostModuleShimFilterSource(config));

  for (const specifier of config.browserShimSpecifiers) {
    assert.ok(filter.test(specifier), `${specifier} should match host shim filter`);
    assert.equal(isBrowserHostSpecifier(specifier, config), true);
  }
  assert.ok(filter.test(`${WEB_SDK_PACKAGE_NAME}/client/hooks/use-compact-viewport`));
  assert.equal(isBrowserHostSpecifier(`${WEB_SDK_PACKAGE_NAME}/client/hooks/use-shell-layout`, config), true);
  assert.ok(!filter.test(`${WEB_SDK_PACKAGE_NAME}/server`));
  assert.ok(!filter.test(`${WEB_SDK_PACKAGE_NAME}/dev`));
  assert.ok(!filter.test('@phosphor-icons/react'));

  assert.deepEqual(hostModuleAliasRules(config), [
    {
      importerIncludes: '@phosphor-icons/react',
      requestPattern: String.raw`^\./context(?:\.es)?\.js$`,
      specifier: '@phosphor-icons/react/lib/context',
    },
  ]);
  assert.equal(HOST_MODULE_GLOBAL, '__DIRIJEN_HOST__');
});

test('new SDK exports and host modules are data-only config changes', () => {
  const synthetic = deriveHostModuleConfigFromPackage({
    exports: {
      '.': './src/index.ts',
      './adapters': './src/adapters/index.ts',
      './client/hooks/*': './src/client/hooks/*.ts',
      './styles/plugin-tokens.css': './src/ui/styles/plugin-tokens.css',
      './server': './src/server/index.ts',
      './dev': './src/dev/index.ts',
      './extra': './src/extra.ts',
    },
  });
  assert.deepEqual(synthetic.sdkBrowserSpecifiers, [
    '@dirijen/web-sdk',
    '@dirijen/web-sdk/adapters',
    '@dirijen/web-sdk/extra',
  ]);
  assert.deepEqual(synthetic.sdkServerSpecifiers, ['@dirijen/web-sdk/server']);
  assert.deepEqual(synthetic.sdkBrowserPatterns, ['@dirijen/web-sdk/client/hooks/*']);
  assert.ok(synthetic.externalSpecifiers.includes('@dirijen/web-sdk/extra'));

  const custom = deriveHostModuleConfigFromPackage(
    { exports: { '.': './src/index.ts' } },
    {
      ...HOST_MODULE_POLICY,
      hostModules: [
        ...HOST_MODULE_POLICY.hostModules,
        { specifier: 'custom-host-module', external: true, browserShim: true },
      ],
    },
  );
  assert.ok(custom.externalSpecifiers.includes('custom-host-module'));
  assert.ok(new RegExp(hostModuleShimFilterSource(custom)).test('custom-host-module'));
});

test('buildPlugin uses the shared host-module config and accepts overrides', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-host-module-parity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src/client.tsx'), 'export const widget = 1;\n');
  await writeFile(join(dir, 'src/server.ts'), 'export function onStart() {}\n');

  const requests: Parameters<BundlerPort['build']>[0][] = [];
  const bundler: BundlerPort = {
    async build(request) {
      requests.push(request);
    },
    async resolveExportNames() {
      return [];
    },
  };
  const custom = deriveHostModuleConfigFromPackage(
    { exports: { '.': './src/index.ts', './server': './src/server/index.ts' } },
    {
      ...HOST_MODULE_POLICY,
      hostModules: [
        ...HOST_MODULE_POLICY.hostModules,
        { specifier: 'custom-host-module', external: true, browserShim: true },
      ],
    },
  );
  const result: BuildPluginResult = await buildPlugin({
    root: dir,
    bundler,
    styleCompiler: { compile: async () => null },
    hostModuleConfig: custom,
  });
  assert.equal(result.ok, true, result.error);

  const serverRequest = requests.find((request) => request.target === 'bun');
  const browserRequest = requests.find((request) => request.target === 'browser');
  assert.ok(serverRequest);
  assert.ok(browserRequest);
  assert.ok(serverRequest.external?.includes('custom-host-module'));
  assert.ok(serverRequest.external?.includes(`${WEB_SDK_PACKAGE_NAME}/server`));
  assert.ok(!browserRequest.external?.includes('custom-host-module'));

  const plugin = browserRequest.plugins?.[0] as BundlerPlugin | undefined;
  assert.ok(plugin);
  const resolveCallbacks: {
    filter: RegExp;
    callback: (args: { path: string; importer?: string }) => unknown;
  }[] = [];
  plugin.setup({
    onResolve(opts, callback) {
      resolveCallbacks.push({ filter: opts.filter, callback });
    },
    onLoad() {},
  });
  const match = resolveCallbacks.find(({ filter }) => filter.test('custom-host-module'));
  assert.deepEqual(match?.callback({ path: 'custom-host-module' }), {
    path: 'custom-host-module',
    namespace: 'dirijen-host-shim',
  });
});
