import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wrapPluginLayer } from '../client/plugins/theme-registry.ts';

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
  readonly target: 'browser' | 'bun' | 'node';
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

function summarizeMetafile(metafile: RawMetafile | undefined, stripPrefix: string): BundleMetafileSummary {
  const outputs = Object.entries(metafile?.outputs ?? {}).map(([path, output]) => ({
    path: path.startsWith(stripPrefix) ? path.slice(stripPrefix.length) : path,
    bytes: output.bytes ?? 0,
    topInputs: Object.entries(output.inputs ?? {})
      .map(([inputPath, input]) => ({
        path: inputPath.startsWith(stripPrefix) ? inputPath.slice(stripPrefix.length) : inputPath,
        bytesInOutput: input.bytesInOutput ?? 0,
      }))
      .sort((a, b) => b.bytesInOutput - a.bytesInOutput)
      .slice(0, 10),
  }));
  outputs.sort((a, b) => b.bytes - a.bytes);
  return { outputs };
}

/** Runtime-neutral JS/TSX bundler port (`Bun.build` on Bun, `esbuild` fallback on Node). */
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
  /** Override the JS/TSX bundler (`Bun.build` on Bun, `esbuild` on Node by default). */
  readonly bundler?: BundlerPort;
  /** Optional lazy bundler factory (primarily for testing fallback error handling). */
  readonly bundlerFactory?: () => Promise<BundlerPort>;
}

export interface BuildPluginResult {
  readonly ok: boolean;
  readonly outDir: string;
  readonly files: readonly string[];
  readonly error?: string;
}

const REACT_HOST_SPECIFIERS = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
] as const;

const SERVER_OR_NON_RUNTIME_SUBPATHS = new Set(['./server', './dev']);

export function deriveBrowserSdkSpecifiers(
  pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'),
): string[] {
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { exports?: Record<string, unknown> };
    const out: string[] = [];
    for (const key of Object.keys(raw.exports ?? {})) {
      if (SERVER_OR_NON_RUNTIME_SUBPATHS.has(key)) continue;
      if (key.includes('*') || key.endsWith('.css')) continue;
      out.push(key === '.' ? '@dirijen/web-sdk' : `@dirijen/web-sdk/${key.slice(2)}`);
    }
    return out;
  } catch {
    return [
      '@dirijen/web-sdk',
      '@dirijen/web-sdk/contracts',
      '@dirijen/web-sdk/display',
      '@dirijen/web-sdk/ui',
      '@dirijen/web-sdk/ui/utils',
      '@dirijen/web-sdk/ui/format',
      '@dirijen/web-sdk/client',
      '@dirijen/web-sdk/client/hooks',
      '@dirijen/web-sdk/client/runtime/responsive',
      '@dirijen/web-sdk/client/plugins/react',
      '@dirijen/web-sdk/plugins',
    ];
  }
}

const DERIVED_BROWSER_SDK_SPECIFIERS = deriveBrowserSdkSpecifiers();

const DEFAULT_EXTERNAL = [
  ...REACT_HOST_SPECIFIERS,
  ...DERIVED_BROWSER_SDK_SPECIFIERS,
  '@dirijen/web-sdk/server',
  '@phosphor-icons/react/lib/context',
];

const BROWSER_HOST_SPECIFIERS = new Set([
  ...REACT_HOST_SPECIFIERS,
  ...DERIVED_BROWSER_SDK_SPECIFIERS,
  '@phosphor-icons/react/lib/context',
]);

function isBrowserHostSpecifier(specifier: string, shimmedSpecifiers: ReadonlySet<string>): boolean {
  return shimmedSpecifiers.has(specifier) || specifier.startsWith('@dirijen/web-sdk/client/hooks/');
}

interface EsbuildLike {
  build: (options: Record<string, unknown>) => Promise<{
    metafile?: {
      outputs?: Record<
        string,
        {
          exports?: readonly string[];
          bytes?: number;
          inputs?: Record<string, { bytesInOutput?: number }>;
        }
      >;
    };
  }>;
}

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
): { pkgDir: string; exportsMap: Record<string, unknown> } {
  const tryPaths: string[] = [];
  if (candidates !== undefined) {
    tryPaths.push(...candidates);
  } else {
    try {
      const req = createRequire(join(root, 'package.json'));
      tryPaths.push(req.resolve('@dirijen/web-sdk/package.json'));
    } catch {
      // Fallback to the workspace/installed location next to this file.
    }
    tryPaths.push(resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'));
  }

  for (const pkgPath of tryPaths) {
    if (!existsSync(pkgPath)) continue;
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { exports?: Record<string, unknown> };
    return { pkgDir: dirname(pkgPath), exportsMap: raw.exports ?? {} };
  }
  throw new Error('Could not locate @dirijen/web-sdk/package.json');
}

function resolveRuntimeExportsViaRequire(specifier: string, root: string): readonly string[] {
  if (specifier === '@phosphor-icons/react/lib/context') {
    return ['IconContext'];
  }
  let mod: Record<string, unknown> | undefined;
  try {
    const req = createRequire(join(root, 'package.json'));
    mod = req(specifier) as Record<string, unknown>;
  } catch {
    const fallbackReq = createRequire(import.meta.url);
    mod = fallbackReq(specifier) as Record<string, unknown>;
  }
  return Object.keys(mod).filter(
    (name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && name !== 'default' && name !== '__esModule',
  );
}

async function resolveEsbuildExportNames(
  esbuildModule: EsbuildLike,
  specifier: string,
  root: string,
): Promise<readonly string[]> {
  if (specifier === '@phosphor-icons/react/lib/context') {
    return ['IconContext'];
  }
  if (specifier.startsWith('@dirijen/web-sdk')) {
    const subpath =
      specifier === '@dirijen/web-sdk' ? '.' : `./${specifier.slice('@dirijen/web-sdk/'.length)}`;
    const { pkgDir, exportsMap } = resolveSdkPackageJson(root);
    let target = exportsMap[subpath];
    if (target === undefined && subpath.startsWith('./client/hooks/')) {
      const hookName = subpath.slice('./client/hooks/'.length);
      if (/^[a-z0-9-]+$/.test(hookName)) {
        target = `./src/client/hooks/${hookName}.ts`;
      }
    }
    const relTarget =
      typeof target === 'string'
        ? target
        : typeof target === 'object' &&
            target !== null &&
            'default' in target &&
            typeof target.default === 'string'
          ? target.default
          : undefined;
    if (relTarget === undefined) return [];
    const entryPath = resolve(pkgDir, relTarget);
    const probe = await esbuildModule.build({
      entryPoints: [entryPath],
      bundle: true,
      packages: 'external',
      format: 'esm',
      write: false,
      metafile: true,
      platform: 'neutral',
      logLevel: 'silent',
    });
    const out = Object.values(probe.metafile?.outputs ?? {})[0];
    return (out?.exports ?? []).filter(
      (name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && name !== 'default',
    );
  }

  return resolveRuntimeExportsViaRequire(specifier, root);
}

/** Create a `BundlerPort` backed by Bun's built-in `Bun.build`. */
export function createBunBundler(
  bun: BunBuildGlobal | null = (globalThis as { Bun?: BunBuildGlobal }).Bun ?? null,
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
      return resolveRuntimeExportsViaRequire(specifier, root);
    },
  };
}

/** Create a `BundlerPort` backed by `esbuild` (Node compatibility fallback). */
export async function createEsbuildBundler(
  loadEsbuild: () => Promise<unknown> = () => import('esbuild'),
): Promise<BundlerPort> {
  let esbuildModule: EsbuildLike;
  try {
    esbuildModule = (await loadEsbuild()) as EsbuildLike;
  } catch (error) {
    throw new Error(
      `esbuild is required for createEsbuildBundler(): ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    async build(request: BundleRequest): Promise<void> {
      const splitting = request.splitting ?? false;
      const entryExt = extname(request.outfile);
      const built = await esbuildModule.build({
        entryPoints: [request.entry],
        ...(splitting
          ? {
              outdir: dirname(request.outfile),
              splitting: true,
              entryNames: basename(request.outfile, entryExt),
              chunkNames: 'chunks/[name]-[hash]',
            }
          : {
              outfile: request.outfile,
            }),
        bundle: true,
        format: 'esm',
        platform: request.target === 'browser' ? 'browser' : 'node',
        target: request.target === 'browser' ? 'es2022' : 'node22',
        external: [...(request.external ?? [])],
        sourcemap: request.sourcemap ?? false,
        minify: request.minify ?? false,
        ...(request.target === 'browser' ? { jsx: 'automatic' } : {}),
        ...(request.define ? { define: request.define } : {}),
        ...(request.plugins ? { plugins: request.plugins } : {}),
        ...(request.metafile ? { metafile: true } : {}),
      });
      if (request.metafile && request.onMetafile) {
        request.onMetafile(summarizeMetafile(built.metafile, `${dirname(request.outfile)}/`));
      }
    },
    resolveExportNames(specifier: string, root: string): Promise<readonly string[]> {
      return resolveEsbuildExportNames(esbuildModule, specifier, root);
    },
  };
}

/** Create the active runtime's default `BundlerPort` (`Bun.build` on Bun, `esbuild` on Node). */
export async function createDefaultBundler(
  bun: BunBuildGlobal | null = (globalThis as { Bun?: BunBuildGlobal }).Bun ?? null,
): Promise<BundlerPort> {
  if (bun && typeof bun.build === 'function') {
    return createBunBundler(bun);
  }
  return createEsbuildBundler();
}

function createHostShimPlugin(
  bundler: BundlerPort,
  shimmedSpecifiers: ReadonlySet<string>,
  root: string,
): BundlerPlugin {
  const exportCache = new Map<string, Promise<readonly string[]>>();
  return {
    name: 'dirijen-host-shim',
    setup(build) {
      build.onResolve(
        { filter: /^(react(-dom)?(\/.*)?|@dirijen\/web-sdk(\/.*)?|@phosphor-icons\/react\/lib\/context)$/ },
        (args) => {
          if (!isBrowserHostSpecifier(args.path, shimmedSpecifiers)) return undefined;
          return { path: args.path, namespace: 'dirijen-host-shim' };
        },
      );
      build.onResolve({ filter: /^\.\/context(?:\.es)?\.js$/ }, (args) => {
        const importer = (args.importer ?? '').replace(/\\/g, '/');
        if (!importer.includes('@phosphor-icons/react')) return undefined;
        return { path: '@phosphor-icons/react/lib/context', namespace: 'dirijen-host-shim' };
      });
      build.onLoad({ filter: /.*/, namespace: 'dirijen-host-shim' }, async (args) => {
        let namesPromise = exportCache.get(args.path);
        if (namesPromise === undefined) {
          namesPromise = bundler.resolveExportNames(args.path, root);
          exportCache.set(args.path, namesPromise);
        }
        const names = await namesPromise;
        const specLiteral = JSON.stringify(args.path);
        const lines = [
          'const __host = globalThis.__DIRIJEN_HOST__;',
          `if (!__host || typeof __host.resolve !== 'function') {`,
          `  throw new Error('[dirijen-plugin] Host module registry (__DIRIJEN_HOST__) is unavailable.');`,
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

export function resolveTailwindCompileDeps(
  root: string,
  bases: readonly string[] = [
    join(root, 'package.json'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'),
    import.meta.url,
  ],
): {
  readonly bin: string;
  readonly themeCss: string;
  readonly utilitiesCss: string;
  readonly tokensCss: string;
} | null {
  const tokensCss = resolve(dirname(fileURLToPath(import.meta.url)), '../ui/styles/plugin-tokens.css');
  if (!existsSync(tokensCss)) return null;
  for (const base of bases) {
    try {
      const req = createRequire(base);
      const cliPkgPath = req.resolve('@tailwindcss/cli/package.json');
      const cliPkg = JSON.parse(readFileSync(cliPkgPath, 'utf8')) as {
        bin?: string | Record<string, string>;
      };
      const relBin = typeof cliPkg.bin === 'string' ? cliPkg.bin : cliPkg.bin?.['tailwindcss'];
      if (!relBin) continue;
      const bin = resolve(dirname(cliPkgPath), relBin);
      const themeCss = req.resolve('tailwindcss/theme.css');
      const utilitiesCss = req.resolve('tailwindcss/utilities.css');
      if (existsSync(bin) && existsSync(themeCss) && existsSync(utilitiesCss)) {
        return { bin, themeCss, utilitiesCss, tokensCss };
      }
    } catch {
      // Try next resolution base.
    }
  }
  return null;
}

function splitTopLevelCssImports(css: string): {
  readonly imports: readonly string[];
  readonly body: string;
} {
  const imports: string[] = [];
  const rest: string[] = [];
  let inLeading = true;
  for (const line of css.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (inLeading && trimmed === '') continue;
    if (inLeading && /^@import\b/.test(trimmed)) {
      imports.push(trimmed);
      continue;
    }
    inLeading = false;
    rest.push(line);
  }
  return { imports, body: rest.join('\n').trim() };
}

function stripTailwindCommentHeader(css: string): string {
  return css.replace(/\/\*![\s\S]*?\*\/\s*/g, '').trim();
}

function hasMaterialTailwindUtilities(css: string): boolean {
  const stripped = css
    .replace(/@layer properties\{[\s\S]*?\}\s*/g, '')
    .replace(/@property\s+--[\w-]+\{[^}]*\}\s*/g, '')
    .trim();
  return stripped.length > 0;
}

async function compilePluginStyles(opts: {
  readonly root: string;
  readonly clientEntry: string;
  readonly stylesEntry: string;
  readonly hasClient: boolean;
  readonly hasStylesFile: boolean;
}): Promise<string | null> {
  const rawStyles = opts.hasStylesFile ? await readFile(opts.stylesEntry, 'utf8') : '';
  const tailwindDeps = opts.hasClient ? resolveTailwindCompileDeps(opts.root) : null;

  if (tailwindDeps === null) {
    if (!opts.hasStylesFile) return null;
    const wrapped = wrapPluginLayer(rawStyles);
    return wrapped === '' ? rawStyles : `${wrapped}\n`;
  }

  const scanRoot = dirname(opts.clientEntry).replace(/\\/g, '/');
  const { imports, body } = splitTopLevelCssImports(rawStyles);
  const workDir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-css-'));
  try {
    const entryCssPath = join(workDir, 'entry.css');
    const outCssPath = join(workDir, 'out.css');
    const entryLines = [
      `@import "${tailwindDeps.themeCss.replace(/\\/g, '/')}" reference;`,
      `@import "${tailwindDeps.utilitiesCss.replace(/\\/g, '/')}" source(none);`,
      `@import "${tailwindDeps.tokensCss.replace(/\\/g, '/')}";`,
      `@source "${scanRoot}/**/*.{ts,tsx}";`,
      ...(body !== '' ? [body] : []),
    ];
    await writeFile(entryCssPath, entryLines.join('\n'), 'utf8');
    execFileSync(tailwindDeps.bin, ['-i', entryCssPath, '-o', outCssPath, '--minify'], {
      cwd: opts.root,
      stdio: 'pipe',
    });
    const compiled = stripTailwindCommentHeader(await readFile(outCssPath, 'utf8'));
    if (!opts.hasStylesFile && imports.length === 0 && !hasMaterialTailwindUtilities(compiled)) {
      return null;
    }
    const combinedRaw = [...imports, compiled].filter(Boolean).join('\n');
    const wrapped = wrapPluginLayer(combinedRaw);
    return wrapped === '' ? rawStyles : `${wrapped}\n`;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Build a plugin's server, browser client, and `@layer`-wrapped CSS artifacts into `dist/`. */
export async function buildPlugin(options: BuildPluginOptions | string = {}): Promise<BuildPluginResult> {
  const opts = typeof options === 'string' ? { root: options } : options;
  const root = resolve(opts.root ?? process.cwd());
  const outDir = resolve(root, opts.outDir ?? 'dist');
  const serverEntry = resolve(root, opts.serverEntry ?? 'src/server.ts');
  const clientEntry = resolve(root, opts.clientEntry ?? 'src/client.tsx');
  const stylesEntry = resolve(root, opts.stylesEntry ?? 'src/styles.css');
  const external = [...DEFAULT_EXTERNAL, ...(opts.external ?? [])];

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
      error: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    const hasClient = existsSync(clientEntry);
    const hasStylesFile = existsSync(stylesEntry);

    if (existsSync(serverEntry)) {
      await bundler.build({
        entry: serverEntry,
        outfile: join(outDir, 'server.js'),
        target: typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : 'node',
        external,
        sourcemap: true,
      });
      files.push('server.js');
    }
    if (hasClient) {
      const shimmedSpecifiers = new Set(external.filter((spec) => BROWSER_HOST_SPECIFIERS.has(spec)));
      const clientExternal = external.filter((spec) => !isBrowserHostSpecifier(spec, shimmedSpecifiers));
      await bundler.build({
        entry: clientEntry,
        outfile: join(outDir, 'client.js'),
        target: 'browser',
        external: clientExternal,
        plugins: [createHostShimPlugin(bundler, shimmedSpecifiers, root)],
        sourcemap: true,
      });
      files.push('client.js');
    }
    if (hasStylesFile || hasClient) {
      const compiledCss = await compilePluginStyles({
        root,
        clientEntry,
        stylesEntry,
        hasClient,
        hasStylesFile,
      });
      if (compiledCss !== null) {
        await writeFile(join(outDir, 'styles.css'), compiledCss);
        files.push('styles.css');
      }
    }
    return { ok: true, outDir, files };
  } catch (error) {
    return { ok: false, outDir, files, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface WatchPluginOptions extends BuildPluginOptions {
  readonly serverUrl?: string | undefined;
  readonly pluginId?: string | undefined;
  readonly onBuild?: (result: BuildPluginResult) => void;
}

/**
 * Rebuild a plugin whenever files under `src/` change and optionally notify a
 * running Dirijen host via `POST /api/plugins/:id/reload` for live SSE hot-reload.
 */
export async function watchPlugin(options: WatchPluginOptions = {}): Promise<{ close: () => void }> {
  const root = resolve(options.root ?? process.cwd());
  const srcDir = resolve(root, 'src');

  const resolvePluginId = (): string | undefined => {
    if (options.pluginId) return options.pluginId;
    const manifestPath = join(root, 'dirijen.plugin.json');
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { id?: string };
        if (parsed.id) return parsed.id;
      } catch {
        // Ignore malformed manifest during edits.
      }
    }
    return undefined;
  };

  const triggerReload = async (): Promise<void> => {
    const res = await buildPlugin(options);
    options.onBuild?.(res);
    if (res.ok && options.serverUrl) {
      const id = resolvePluginId();
      if (id) {
        const base = options.serverUrl.replace(/\/+$/, '');
        await fetch(`${base}/api/plugins/${encodeURIComponent(id)}/reload`, { method: 'POST' }).catch(
          () => {},
        );
      }
    }
  };

  await triggerReload();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher = existsSync(srcDir)
    ? watch(srcDir, { recursive: true }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void triggerReload();
        }, 120);
      })
    : undefined;

  return {
    close() {
      if (timer) clearTimeout(timer);
      watcher?.close();
    },
  };
}
