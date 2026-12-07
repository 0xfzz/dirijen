import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wrapPluginLayer } from '../client/plugins/theme-registry.ts';

export interface BundlerResolveArgs {
  readonly path: string;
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
}

export interface BuildPluginResult {
  readonly ok: boolean;
  readonly outDir: string;
  readonly files: readonly string[];
  readonly error?: string;
}

const DEFAULT_EXTERNAL = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  '@dirijen/web-sdk',
  '@dirijen/web-sdk/ui',
  '@dirijen/web-sdk/ui/utils',
  '@dirijen/web-sdk/ui/format',
  '@dirijen/web-sdk/client',
  '@dirijen/web-sdk/server',
  '@dirijen/web-sdk/display',
];

const BROWSER_HOST_SPECIFIERS = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  '@dirijen/web-sdk',
  '@dirijen/web-sdk/ui',
  '@dirijen/web-sdk/ui/utils',
  '@dirijen/web-sdk/ui/format',
  '@dirijen/web-sdk/client',
  '@dirijen/web-sdk/display',
]);

interface EsbuildLike {
  build: (options: Record<string, unknown>) => Promise<{
    metafile?: { outputs?: Record<string, { exports?: readonly string[] }> };
  }>;
}

function resolveSdkPackageJson(root: string): { pkgDir: string; exportsMap: Record<string, unknown> } {
  const tryPaths: string[] = [];
  try {
    const req = createRequire(join(root, 'package.json'));
    tryPaths.push(req.resolve('@dirijen/web-sdk/package.json'));
  } catch {
    // Fallback to the workspace/installed location next to this file.
  }
  tryPaths.push(resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'));

  for (const pkgPath of tryPaths) {
    if (!existsSync(pkgPath)) continue;
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { exports?: Record<string, unknown> };
    return { pkgDir: dirname(pkgPath), exportsMap: raw.exports ?? {} };
  }
  throw new Error('Could not locate @dirijen/web-sdk/package.json');
}

interface BunBuildGlobal {
  build(options: Record<string, unknown>): Promise<{
    success: boolean;
    logs?: readonly { message?: string }[];
  }>;
}

function resolveRuntimeExportsViaRequire(specifier: string, root: string): readonly string[] {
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
  if (specifier.startsWith('@dirijen/web-sdk')) {
    const subpath =
      specifier === '@dirijen/web-sdk' ? '.' : `./${specifier.slice('@dirijen/web-sdk/'.length)}`;
    const { pkgDir, exportsMap } = resolveSdkPackageJson(root);
    const target = exportsMap[subpath];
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
export function createBunBundler(): BundlerPort {
  const bun = (globalThis as { Bun?: BunBuildGlobal }).Bun;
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
      });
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
export async function createEsbuildBundler(): Promise<BundlerPort> {
  let esbuildModule: EsbuildLike;
  try {
    esbuildModule = (await import('esbuild')) as unknown as EsbuildLike;
  } catch (error) {
    throw new Error(
      `esbuild is required for createEsbuildBundler(): ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    async build(request: BundleRequest): Promise<void> {
      const splitting = request.splitting ?? false;
      const entryExt = extname(request.outfile);
      await esbuildModule.build({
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
      });
    },
    resolveExportNames(specifier: string, root: string): Promise<readonly string[]> {
      return resolveEsbuildExportNames(esbuildModule, specifier, root);
    },
  };
}

/** Create the active runtime's default `BundlerPort` (`Bun.build` on Bun, `esbuild` on Node). */
export async function createDefaultBundler(): Promise<BundlerPort> {
  const bun = (globalThis as { Bun?: BunBuildGlobal }).Bun;
  if (bun && typeof bun.build === 'function') {
    return createBunBundler();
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
      build.onResolve({ filter: /^(react(-dom)?(\/.*)?|@dirijen\/web-sdk(\/.*)?)$/ }, (args) => {
        if (!shimmedSpecifiers.has(args.path)) return undefined;
        return { path: args.path, namespace: 'dirijen-host-shim' };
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
    bundler = opts.bundler ?? (await createDefaultBundler());
  } catch (error) {
    return {
      ok: false,
      outDir,
      files,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  try {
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
    if (existsSync(clientEntry)) {
      const shimmedSpecifiers = new Set(external.filter((spec) => BROWSER_HOST_SPECIFIERS.has(spec)));
      const clientExternal = external.filter((spec) => !shimmedSpecifiers.has(spec));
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
    if (existsSync(stylesEntry)) {
      const rawCss = await readFile(stylesEntry, 'utf8');
      // Reuse the runtime wrapper so build-time and runtime layering cannot drift.
      // The previous substring guard here was defeated by a comment or a top-level
      // `@import` (see the same fix in theme-registry.ts).
      const wrapped = wrapPluginLayer(rawCss);
      await writeFile(join(outDir, 'styles.css'), wrapped === '' ? rawCss : `${wrapped}\n`);
      files.push('styles.css');
    }
    return { ok: true, outDir, files };
  } catch (error) {
    return { ok: false, outDir, files, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface LintPluginUiOptions {
  readonly root?: string;
  readonly files?: readonly string[];
}

export interface LintPluginUiViolation {
  readonly file: string;
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
}

export interface LintPluginUiResult {
  readonly ok: boolean;
  readonly violations: readonly LintPluginUiViolation[];
}

const BANNED_HTML_TAGS = new Set([
  'button',
  'input',
  'select',
  'option',
  'textarea',
  'label',
  'dialog',
  'details',
  'summary',
  'hr',
]);
const BANNED_ICON_PACKAGES = new Set([
  'lucide-react',
  '@heroicons/react',
  'react-icons',
  '@radix-ui/react-icons',
]);
const FORBIDDEN_COLORS = /(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\brgba?\s*\()/;

function walkPluginTsFiles(dir: string, root: string, out: string[]): void {
  let entries: import('node:fs').Dirent[];
  try {
    const fsSync = createRequire(import.meta.url)('node:fs') as typeof import('node:fs');
    entries = fsSync.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPluginTsFiles(full, root, out);
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      const rel = full.slice(root.length + 1).replace(/\\/g, '/');
      out.push(rel);
    }
  }
}

function tryLoadTypeScript(root: string): typeof import('typescript') | null {
  for (const base of [join(root, 'package.json'), import.meta.url]) {
    try {
      return createRequire(base)('typescript') as typeof import('typescript');
    } catch {
      // Try next resolution root.
    }
  }
  return null;
}

function lintSourceWithTypeScript(
  ts: typeof import('typescript'),
  rel: string,
  source: string,
  isPrimitive: boolean,
  violations: LintPluginUiViolation[],
): void {
  const kind = rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, kind);
  let importsCn = false;
  let hasDataSlot = false;
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  const visit = (node: import('typescript').Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (BANNED_ICON_PACKAGES.has(spec) || [...BANNED_ICON_PACKAGES].some((p) => spec.startsWith(`${p}/`))) {
        violations.push({
          file: rel,
          rule: 'shadcn/icon-library',
          message: `Forbidden icon import '${spec}' — use '@phosphor-icons/react' only.`,
          line: lineOf(node.getStart(sf)),
        });
      }
      if (
        spec === '@dirijen/web-sdk/ui' ||
        spec === '@dirijen/web-sdk/ui/utils' ||
        spec.endsWith('lib/utils.ts')
      ) {
        importsCn = true;
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      if (!isPrimitive) {
        if (BANNED_HTML_TAGS.has(tag)) {
          violations.push({
            file: rel,
            rule: 'shadcn/no-raw-primitive',
            message: `Raw <${tag}> is disallowed outside ui/ primitives; use @dirijen/web-sdk/ui components.`,
            line: lineOf(node.getStart(sf)),
          });
        }
        if (tag === 'div') {
          const hasRoleAlert = node.attributes.properties.some(
            (attr) =>
              ts.isJsxAttribute(attr) &&
              attr.name.getText(sf) === 'role' &&
              attr.initializer !== undefined &&
              ts.isStringLiteral(attr.initializer) &&
              attr.initializer.text === 'alert',
          );
          if (hasRoleAlert) {
            violations.push({
              file: rel,
              rule: 'shadcn/use-alert-primitive',
              message: 'Use <Alert> instead of raw <div role="alert">.',
              line: lineOf(node.getStart(sf)),
            });
          }
        }
        if (tag === 'svg') {
          violations.push({
            file: rel,
            rule: 'shadcn/no-raw-svg-icon',
            message: 'Raw <svg> is disallowed; use @phosphor-icons/react components.',
            line: lineOf(node.getStart(sf)),
          });
        }
      }
    }

    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sf);
      if (attrName === 'data-slot') hasDataSlot = true;
      if (
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        FORBIDDEN_COLORS.test(node.initializer.text)
      ) {
        violations.push({
          file: rel,
          rule: 'shadcn/no-hardcoded-color',
          message: `Avoid hardcoded color literal in '${attrName}'; use semantic CSS tokens.`,
          line: lineOf(node.getStart(sf)),
        });
      }
    }

    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      !ts.isImportDeclaration(node.parent) &&
      FORBIDDEN_COLORS.test(node.text)
    ) {
      let inJsx = false;
      let cur: import('typescript').Node | undefined = node.parent;
      while (cur !== undefined) {
        if (ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur) || ts.isJsxAttribute(cur)) {
          inJsx = true;
          break;
        }
        cur = cur.parent;
      }
      if (inJsx) {
        violations.push({
          file: rel,
          rule: 'shadcn/no-hardcoded-color',
          message: 'Avoid hardcoded color literal; use semantic CSS tokens.',
          line: lineOf(node.getStart(sf)),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  if (isPrimitive) {
    if (!importsCn) {
      violations.push({
        file: rel,
        rule: 'shadcn/primitive-cn',
        message: 'UI primitive must import cn() from @dirijen/web-sdk/ui or lib/utils.ts',
        line: 1,
      });
    }
    if (!hasDataSlot) {
      violations.push({
        file: rel,
        rule: 'shadcn/primitive-data-slot',
        message: 'UI primitive must expose data-slot="..."',
        line: 1,
      });
    }
  }
}

export function lintPluginUi(options: LintPluginUiOptions | string = {}): LintPluginUiResult {
  const opts = typeof options === 'string' ? { root: options } : options;
  const root = resolve(opts.root ?? process.cwd());
  let files: string[];
  if (opts.files !== undefined) {
    files = [...opts.files];
  } else {
    files = [];
    const srcDir = resolve(root, 'src');
    if (existsSync(srcDir)) {
      walkPluginTsFiles(srcDir, root, files);
    }
    if (files.length === 0) {
      files = ['src/client.tsx', 'src/client.ts', 'src/ui.tsx'];
    }
  }

  const ts = tryLoadTypeScript(root);
  const violations: LintPluginUiViolation[] = [];

  for (const relative of files) {
    const file = resolve(root, relative);
    if (!existsSync(file)) continue;
    const source = readFileTextSync(file);
    const normalizedRel = relative.replace(/\\/g, '/');
    const isPrimitive = /(?:^|\/)components\/ui\//.test(normalizedRel);

    if (ts !== null) {
      lintSourceWithTypeScript(ts, normalizedRel, source, isPrimitive, violations);
      continue;
    }

    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!isPrimitive) {
        for (const tag of BANNED_HTML_TAGS) {
          if (new RegExp(`<${tag}(?:\\s|>|$)`).test(line)) {
            violations.push({
              file: normalizedRel,
              rule: 'shadcn/no-raw-primitive',
              message: `Raw <${tag}> is disallowed outside ui/ primitives; use @dirijen/web-sdk/ui components.`,
              line: index + 1,
            });
          }
        }
        if (/<svg(?:\s|>|$)/.test(line)) {
          violations.push({
            file: normalizedRel,
            rule: 'shadcn/no-raw-svg-icon',
            message: 'Raw <svg> is disallowed; use @phosphor-icons/react components.',
            line: index + 1,
          });
        }
      }
      if (FORBIDDEN_COLORS.test(line)) {
        violations.push({
          file: normalizedRel,
          rule: 'shadcn/no-hardcoded-color',
          message: 'Avoid hardcoded color literals; use semantic CSS tokens.',
          line: index + 1,
        });
      }
    });
    if (isPrimitive && !source.includes('data-slot')) {
      violations.push({
        file: normalizedRel,
        rule: 'shadcn/primitive-data-slot',
        message: 'expected at least one data-slot attribute',
        line: 1,
      });
    }
    if (isPrimitive && !source.includes('cn(')) {
      violations.push({
        file: normalizedRel,
        rule: 'shadcn/primitive-cn',
        message: 'expected cn() usage',
        line: 1,
      });
    }
  }

  return { ok: violations.length === 0, violations };
}

function readFileTextSync(file: string): string {
  return readFileSync(file, 'utf8');
}
