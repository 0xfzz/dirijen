/**
 * Plugin bundler/watch orchestration.
 *
 * Platform boundary: this module orchestrates dev builds through injected ports
 * (`BundlerPort`, `StyleCompilerPort`, `FileWatcherPort`, `HostReloadPort`,
 * timers), so tests and alternate runtimes can replace Bun/Node/Tailwind/HTTP
 * access. The default adapters under `src/dev/` are the only place dev tooling
 * touches the host runtime; production HTTP serving remains behind
 * `HttpServerAdapter` (`Bun.serve`) in `@dirijen/web`.
 */
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFileSync } from '@dirijen/platform';
import { existsSync, mkdir, readFile, writeFile } from '@dirijen/platform/fs';
import { errorMessage } from '@dirijen/protocol';
import { readPluginManifestResult } from '../plugins/manifest-reader.ts';
import { isRecord } from '../shared/primitives.ts';
import { createPlatformFileWatcher } from './file-watcher.ts';
import { createFetchHostReloadPort } from './host-reload.ts';
import { createNodeModuleLoader } from './node-module-loader.ts';
import {
  deriveHostModuleConfigFromPackage,
  HOST_MODULE_GLOBAL,
  type HostModuleConfig,
  hostModuleAliasRules,
  hostModuleShimFilterSource,
  isBrowserHostSpecifier,
  summarizeMetafile,
} from './plugin-build-policy.ts';
import type {
  FileWatcherPort,
  HostReloadPort,
  ModuleLoaderPort,
  StyleCompilerPort,
  TimerPort,
} from './ports.ts';
import { createDefaultStyleCompiler } from './style-compiler.ts';
import { createDefaultTimerPort } from './timers.ts';

export { resolveTailwindCompileDeps } from './style-compiler.ts';

export interface BundlerResolveArgs {
  readonly path: string;
  readonly importer?: string;
}

export interface BundlerResolveResult {
  readonly path: string;
  readonly namespace?: string;
}

export interface BundlerLoadArgs {
  readonly path: string;
  readonly namespace?: string;
}

export interface BundlerLoadResult {
  readonly contents: string;
  readonly loader?: 'js' | 'jsx' | 'ts' | 'tsx';
}

export interface BundlerPluginBuilder {
  onResolve(
    opts: { filter: RegExp; namespace?: string },
    cb: (
      args: BundlerResolveArgs,
    ) => BundlerResolveResult | undefined | Promise<BundlerResolveResult | undefined>,
  ): void;
  onLoad(
    opts: { filter: RegExp; namespace: string },
    cb: (args: BundlerLoadArgs) => BundlerLoadResult | Promise<BundlerLoadResult>,
  ): void;
}

export interface BundlerPlugin {
  readonly name: string;
  setup(build: BundlerPluginBuilder): void;
}

export interface BundleRequest {
  readonly entry: string;
  readonly outfile: string;
  readonly target: 'browser' | 'bun';
  readonly external?: readonly string[];
  readonly sourcemap?: boolean | 'inline';
  readonly minify?: boolean;
  readonly plugins?: readonly BundlerPlugin[];
  readonly define?: Readonly<Record<string, string>>;
  readonly splitting?: boolean;
  /** Ask the bundler for its metafile; the normalized summary goes to `onMetafile`. */
  readonly metafile?: boolean;
  readonly onMetafile?: (summary: BundleMetafileSummary) => void;
}

/** Bundler-agnostic metafile summary: output sizes + top input contributors per output. */
export interface BundleMetafileSummary {
  readonly outputs: readonly {
    readonly path: string;
    readonly bytes: number;
    readonly topInputs: readonly { readonly path: string; readonly bytesInOutput: number }[];
  }[];
}

interface RawMetafile {
  readonly outputs?: Record<
    string,
    {
      readonly bytes?: number;
      readonly inputs?: Record<string, { readonly bytesInOutput?: number }>;
    }
  >;
}

/** JS/TSX bundler port backed by `Bun.build`. */
export interface BundlerPort {
  build(request: BundleRequest): Promise<void>;
  resolveExportNames(specifier: string, root: string): Promise<readonly string[]>;
}

export interface BuildPluginOptions {
  readonly root?: string;
  readonly outDir?: string;
  readonly serverEntry?: string;
  readonly clientEntry?: string;
  readonly stylesEntry?: string;
  readonly external?: readonly string[];
  /** Override the JS/TSX bundler (`Bun.build` by default). */
  readonly bundler?: BundlerPort;
  /** Optional lazy bundler factory (primarily for testing fallback error handling). */
  readonly bundlerFactory?: () => Promise<BundlerPort>;
  /** Override Tailwind/build execution (defaults to `createDefaultStyleCompiler`). */
  readonly styleCompiler?: StyleCompilerPort;
  /** Override host-module shim/external selection (defaults to derived package exports). */
  readonly hostModuleConfig?: HostModuleConfig | undefined;
}

export interface BuildPluginResult {
  readonly ok: boolean;
  readonly outDir: string;
  readonly files: readonly string[];
  readonly error?: string;
}

const DEFAULT_PACKAGE_JSON_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json');

/** Minimal declarative fallback if the SDK manifest cannot be read from any candidate path. */
const FALLBACK_PACKAGE_MANIFEST = { exports: { '.': './src/index.ts' } };

export function resolveHostModuleConfig(pkgPath = DEFAULT_PACKAGE_JSON_PATH): HostModuleConfig {
  for (const candidate of new Set([pkgPath, DEFAULT_PACKAGE_JSON_PATH])) {
    try {
      return deriveHostModuleConfigFromPackage(readJsonFileSync(candidate));
    } catch {
      // Try the package manifest next to this module before the minimal fallback.
    }
  }
  return deriveHostModuleConfigFromPackage(FALLBACK_PACKAGE_MANIFEST);
}

export function deriveBrowserSdkSpecifiers(pkgPath = DEFAULT_PACKAGE_JSON_PATH): string[] {
  return [...resolveHostModuleConfig(pkgPath).sdkBrowserSpecifiers];
}

const DEFAULT_HOST_MODULE_CONFIG = resolveHostModuleConfig();

interface BunBuildGlobal {
  build(options: Record<string, unknown>): Promise<{
    success: boolean;
    logs?: readonly { message?: string }[];
    metafile?: RawMetafile;
  }>;
}

export function resolveSdkPackageJson(
  root: string,
  candidates?: readonly string[],
  moduleLoader: ModuleLoaderPort = createNodeModuleLoader(),
): { pkgDir: string; exportsMap: Record<string, unknown> } {
  const tryPaths: string[] = [];
  if (candidates !== undefined) {
    tryPaths.push(...candidates);
  } else {
    try {
      tryPaths.push(moduleLoader.resolve('@dirijen/web-sdk/package.json', join(root, 'package.json')));
    } catch {
      // Fallback to the workspace/installed location next to this file.
    }
    tryPaths.push(resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'));
  }

  for (const pkgPath of tryPaths) {
    if (!existsSync(pkgPath)) continue;
    const raw = readJsonFileSync(pkgPath);
    const exportsField = isRecord(raw) ? raw['exports'] : undefined;
    return { pkgDir: dirname(pkgPath), exportsMap: isRecord(exportsField) ? exportsField : {} };
  }
  throw new Error('Could not locate @dirijen/web-sdk/package.json');
}

function resolveRuntimeExportsViaRequire(
  specifier: string,
  root: string,
  moduleLoader: ModuleLoaderPort,
): readonly string[] {
  if (specifier === '@phosphor-icons/react/lib/context') {
    return ['IconContext'];
  }
  let mod: Record<string, unknown>;
  try {
    mod = moduleLoader.load(specifier, join(root, 'package.json')) as Record<string, unknown>;
  } catch {
    try {
      mod = moduleLoader.load(specifier, import.meta.url) as Record<string, unknown>;
    } catch {
      return [];
    }
  }
  return Object.keys(mod).filter(
    (name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && name !== 'default' && name !== '__esModule',
  );
}

function resolveBunBuildGlobal(): BunBuildGlobal | null {
  const candidate: unknown = (globalThis as { Bun?: unknown }).Bun;
  if (typeof candidate !== 'object' || candidate === null) return null;
  const build = Reflect.get(candidate, 'build');
  if (typeof build !== 'function') return null;
  return {
    build: (options) => {
      const output: ReturnType<BunBuildGlobal['build']> = Reflect.apply(build, candidate, [options]);
      return output;
    },
  };
}

/** Create a `BundlerPort` backed by Bun's built-in `Bun.build`. */
export function createBunBundler(
  bun: BunBuildGlobal | null = resolveBunBuildGlobal(),
  moduleLoader: ModuleLoaderPort = createNodeModuleLoader(),
): BundlerPort {
  if (!bun || typeof bun.build !== 'function') {
    throw new Error('Bun.build is unavailable in the current runtime');
  }

  return {
    async build(request: BundleRequest): Promise<void> {
      const result = await bun.build({
        entrypoints: [request.entry],
        outdir: dirname(request.outfile),
        splitting: request.splitting ?? false,
        naming: request.splitting
          ? {
              entry: basename(request.outfile),
              chunk: 'chunks/[name]-[hash].[ext]',
              asset: 'assets/[name]-[hash].[ext]',
            }
          : basename(request.outfile),
        format: 'esm',
        target: request.target,
        external: [...(request.external ?? [])],
        sourcemap: request.sourcemap === 'inline' ? 'inline' : request.sourcemap === true ? 'linked' : 'none',
        minify: request.minify ?? false,
        define: {
          ...(request.target === 'browser' ? { 'process.env.NODE_ENV': '"production"' } : {}),
          ...(request.define ?? {}),
        },
        ...(request.plugins ? { plugins: request.plugins } : {}),
        ...(request.metafile ? { metafile: true } : {}),
      });
      if (request.metafile && request.onMetafile) {
        request.onMetafile(summarizeMetafile(result.metafile, `${dirname(request.outfile)}/`));
      }
      if (!result.success) {
        const msg = (result.logs ?? [])
          .map((l) => l.message ?? String(l))
          .filter(Boolean)
          .join('; ');
        throw new Error(msg || `Bun.build failed for ${request.entry}`);
      }
    },
    async resolveExportNames(specifier: string, root: string): Promise<readonly string[]> {
      return resolveRuntimeExportsViaRequire(specifier, root, moduleLoader);
    },
  };
}

/** Create the default `BundlerPort` backed by `Bun.build`. */
export async function createDefaultBundler(
  bun: BunBuildGlobal | null = resolveBunBuildGlobal(),
  moduleLoader: ModuleLoaderPort = createNodeModuleLoader(),
): Promise<BundlerPort> {
  return createBunBundler(bun, moduleLoader);
}

function createHostShimPlugin(
  bundler: BundlerPort,
  hostModules: HostModuleConfig,
  root: string,
): BundlerPlugin {
  const exportCache = new Map<string, Promise<readonly string[]>>();
  const shimFilter = new RegExp(hostModuleShimFilterSource(hostModules));
  const aliasRules = hostModuleAliasRules(hostModules);
  return {
    name: 'dirijen-host-shim',
    setup(build) {
      build.onResolve({ filter: shimFilter }, (args) => {
        if (!isBrowserHostSpecifier(args.path, hostModules)) return undefined;
        return { path: args.path, namespace: 'dirijen-host-shim' };
      });
      for (const alias of aliasRules) {
        build.onResolve({ filter: new RegExp(alias.requestPattern) }, (args) => {
          const importer = (args.importer ?? '').replace(/\\/g, '/');
          if (!importer.includes(alias.importerIncludes)) return undefined;
          return { path: alias.specifier, namespace: 'dirijen-host-shim' };
        });
      }
      build.onLoad({ filter: /.*/, namespace: 'dirijen-host-shim' }, async (args) => {
        let namesPromise = exportCache.get(args.path);
        if (namesPromise === undefined) {
          namesPromise = bundler.resolveExportNames(args.path, root);
          exportCache.set(args.path, namesPromise);
        }
        const names = await namesPromise;
        const specLiteral = JSON.stringify(args.path);
        const globalLiteral = JSON.stringify(HOST_MODULE_GLOBAL);
        const lines = [
          `const __host = globalThis[${globalLiteral}];`,
          `if (!__host || typeof __host.resolve !== 'function') {`,
          `  throw new Error('[dirijen-plugin] Host module registry (${HOST_MODULE_GLOBAL}) is unavailable.');`,
          '}',
          `const __mod = __host.resolve(${specLiteral});`,
          `if (!__mod) {`,
          `  throw new Error('[dirijen-plugin] Host module not provided: ' + ${specLiteral});`,
          '}',
          'const __def = __mod.default !== undefined ? __mod.default : __mod;',
          'export default __def;',
          ...names.map((name) => `export const ${name} = __mod[${JSON.stringify(name)}];`),
        ];
        return { contents: lines.join('\n'), loader: 'js' };
      });
    },
  };
}

/** Build a plugin's server, browser client, and `@layer`-wrapped CSS artifacts into `dist/`. */
export async function buildPlugin(options: BuildPluginOptions | string = {}): Promise<BuildPluginResult> {
  const opts = typeof options === 'string' ? { root: options } : options;
  const root = resolve(opts.root ?? process.cwd());
  const outDir = resolve(root, opts.outDir ?? 'dist');
  const serverEntry = resolve(root, opts.serverEntry ?? 'src/server.ts');
  const clientEntry = resolve(root, opts.clientEntry ?? 'src/client.tsx');
  const stylesEntry = resolve(root, opts.stylesEntry ?? 'src/styles.css');
  const hostModules = opts.hostModuleConfig ?? DEFAULT_HOST_MODULE_CONFIG;
  const external = [...hostModules.externalSpecifiers, ...(opts.external ?? [])];
  const styleCompiler = opts.styleCompiler ?? createDefaultStyleCompiler();

  await mkdir(outDir, { recursive: true });
  const files: string[] = [];

  let bundler: BundlerPort;
  try {
    bundler = opts.bundler ?? (await (opts.bundlerFactory ?? createDefaultBundler)());
  } catch (error) {
    return {
      ok: false,
      outDir,
      files,
      error: errorMessage(error),
    };
  }

  try {
    const hasClient = existsSync(clientEntry);
    const hasStylesFile = existsSync(stylesEntry);

    if (existsSync(serverEntry)) {
      await bundler.build({
        entry: serverEntry,
        outfile: join(outDir, 'server.js'),
        target: 'bun',
        external,
        sourcemap: true,
      });
      files.push('server.js');
    }
    if (hasClient) {
      const clientExternal = external.filter((spec) => !isBrowserHostSpecifier(spec, hostModules));
      await bundler.build({
        entry: clientEntry,
        outfile: join(outDir, 'client.js'),
        target: 'browser',
        external: clientExternal,
        plugins: [createHostShimPlugin(bundler, hostModules, root)],
        sourcemap: true,
      });
      files.push('client.js');
    }
    if (hasStylesFile || hasClient) {
      const rawStyles = hasStylesFile ? await readFile(stylesEntry, 'utf8') : '';
      const compiledCss = await styleCompiler.compile({
        root,
        clientEntry,
        stylesEntry,
        hasClient,
        hasStylesFile,
        rawStyles,
      });
      if (compiledCss !== null) {
        await writeFile(join(outDir, 'styles.css'), compiledCss);
        files.push('styles.css');
      }
    }
    return { ok: true, outDir, files };
  } catch (error) {
    return { ok: false, outDir, files, error: errorMessage(error) };
  }
}

export interface WatchPluginOptions extends BuildPluginOptions {
  readonly serverUrl?: string | undefined;
  readonly pluginId?: string | undefined;
  readonly onBuild?: (result: BuildPluginResult) => void;
  /** Override recursive filesystem watching (defaults to platform `fs.watch`). */
  readonly fileWatcher?: FileWatcherPort | undefined;
  /** Override host reload notification (defaults to `fetch` POST). */
  readonly hostReload?: HostReloadPort | undefined;
  /** Override debounce timers for deterministic tests. */
  readonly timers?: TimerPort | undefined;
  /** Debounce window for filesystem bursts (default 120ms). */
  readonly debounceMs?: number | undefined;
}

/**
 * Rebuild a plugin whenever files under `src/` change and optionally notify a
 * running Dirijen host via `POST /api/plugins/:id/reload` for live SSE hot-reload.
 */
export async function watchPlugin(options: WatchPluginOptions = {}): Promise<{ close: () => Promise<void> }> {
  const root = resolve(options.root ?? process.cwd());
  const srcDir = resolve(root, 'src');
  const timers = options.timers ?? createDefaultTimerPort();
  const fileWatcher = options.fileWatcher ?? createPlatformFileWatcher();
  const hostReload = options.hostReload ?? createFetchHostReloadPort();
  const debounceMs = options.debounceMs ?? 120;

  const resolvePluginId = async (): Promise<string | undefined> => {
    if (options.pluginId) return options.pluginId;
    const result = await readPluginManifestResult(root);
    return result.manifest?.id;
  };

  let closed = false;
  let dirty = false;
  let activeBuild: Promise<void> | null = null;
  let backgroundError: unknown = null;

  const buildOnce = async (): Promise<void> => {
    const res = await buildPlugin(options);
    options.onBuild?.(res);
    if (res.ok && options.serverUrl) {
      const id = await resolvePluginId();
      if (id) {
        await hostReload.reload({ serverUrl: options.serverUrl, pluginId: id }).catch(() => {});
      }
    }
  };

  const triggerReload = (): Promise<void> => {
    if (closed) return Promise.resolve();
    dirty = true;
    if (activeBuild !== null) return activeBuild;
    const running = (async () => {
      while (dirty && !closed) {
        dirty = false;
        await buildOnce();
      }
    })();
    activeBuild = running;
    void running
      .catch((error: unknown) => {
        backgroundError ??= error;
      })
      .finally(() => {
        if (activeBuild === running) activeBuild = null;
      });
    return running;
  };

  const reportBackgroundError = (error: unknown): void => {
    backgroundError ??= error;
  };
  await triggerReload();

  let timer: unknown;
  let timerPending = false;
  const watcher = fileWatcher.watch(srcDir, () => {
    if (closed) return;
    if (timerPending) timers.clearTimeout(timer);
    timerPending = true;
    timer = timers.setTimeout(() => {
      timerPending = false;
      void triggerReload().catch(reportBackgroundError);
    }, debounceMs);
  });

  let closePromise: Promise<void> | null = null;
  return {
    close() {
      closePromise ??= (async () => {
        closed = true;
        if (timerPending) timers.clearTimeout(timer);
        timerPending = false;
        await Promise.resolve(watcher?.close());
        const pending = activeBuild;
        if (pending !== null) await pending.catch(reportBackgroundError);
        if (backgroundError !== null) throw backgroundError;
      })();
      return closePromise;
    },
  };
}
