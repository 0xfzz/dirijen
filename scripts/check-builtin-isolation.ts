/**
 * Built-in isolation guard.
 *
 * Built-in packages must be host infrastructure: they may discover concrete
 * harness adapters and plugins through manifests and directories, but they must
 * never depend on, import, style, or branch on a concrete harness adapter or
 * plugin implementation.
 *
 * This check runs as part of `bun run check` and derives concrete adapter/plugin
 * names from the workspace, so adding a new adapter or plugin automatically
 * extends the guard without editing this file.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_ROOT = join(ROOT, 'packages');
const PLUGINS_ROOT = join(ROOT, 'plugins');

interface Manifest {
  name?: string;
}

interface PluginManifest {
  id?: string;
  displayName?: string;
}

interface AdapterManifest {
  id?: string;
  displayName?: string;
}

interface IsolatedPackage {
  dir: string;
  name: string;
}

const CONCRETE_ADAPTER_DIR_PREFIX = 'adapter-';
const DEPENDENCY_FIELDS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'devDependencies',
] as const;

/**
 * Allowed production dependency layers for built-in packages. The workspace is
 * a DAG with this order:
 *
 *   protocol -> platform -> harness-kit -> exec/acp
 *   runtime -> coordination/web-sdk -> web/cli
 *
 * Concrete `adapter-*` packages are checked separately by the isolation scan.
 * Development dependencies are intentionally not constrained here because
 * toolkits exercise their contract through runtime-based conformance tests.
 */
const LAYER_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  protocol: [],
  platform: ['@dirijen/protocol'],
  'harness-kit': ['@dirijen/protocol', '@dirijen/platform'],
  exec: ['@dirijen/protocol', '@dirijen/platform', '@dirijen/harness-kit'],
  acp: ['@dirijen/protocol', '@dirijen/platform', '@dirijen/harness-kit'],
  runtime: ['@dirijen/protocol', '@dirijen/platform'],
  coordination: ['@dirijen/protocol', '@dirijen/platform', '@dirijen/runtime'],
  'web-sdk': ['@dirijen/protocol', '@dirijen/platform', '@dirijen/runtime'],
  'plugin-annotation': [],
  cli: [
    '@dirijen/protocol',
    '@dirijen/platform',
    '@dirijen/runtime',
    '@dirijen/coordination',
    '@dirijen/exec',
    '@dirijen/harness-kit',
    '@dirijen/acp',
  ],
  web: [
    '@dirijen/protocol',
    '@dirijen/platform',
    '@dirijen/runtime',
    '@dirijen/coordination',
    '@dirijen/exec',
    '@dirijen/harness-kit',
    '@dirijen/acp',
    '@dirijen/web-sdk',
  ],
};

const SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  '.turbo',
  'coverage',
  'test',
  'tests',
  'bench',
  'docs',
  'examples',
  'public',
]);

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const STYLE_EXTENSIONS = /\.css$/;
const TEST_EXTENSIONS = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function readDirectory(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function walkFiles(
  dir: string,
  predicate: (path: string) => boolean,
  options: { skipTests?: boolean } = {},
): Promise<string[]> {
  const entries = await readDirectory(dir);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) return [];
        return walkFiles(path, predicate, options);
      }
      if (!entry.isFile()) return [];
      if (options.skipTests && TEST_EXTENSIONS.test(entry.name)) return [];
      return predicate(path) ? [path] : [];
    }),
  );
  return nested.flat();
}

/**
 * Remove comments while preserving newlines and string/template contents so
 * line numbers stay accurate and URL/regex literals are not mistaken for
 * comments. CSS only needs block comments stripped.
 */
function stripComments(source: string, css = false): string {
  if (css) {
    return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
  }

  let out = '';
  let i = 0;
  let state: 'normal' | 'single' | 'double' | 'template' | 'line' | 'block' = 'normal';
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (state === 'normal') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'template';
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'normal';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        out += '  ';
        i += 2;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // String or template literal: preserve contents, respect escapes.
    out += ch;
    if (ch === '\\') {
      const escaped = source[i + 1];
      if (escaped !== undefined) {
        out += escaped;
        i += 2;
        continue;
      }
    }
    if (
      (state === 'single' && ch === "'") ||
      (state === 'double' && ch === '"') ||
      (state === 'template' && ch === '`')
    ) {
      state = 'normal';
    }
    i += 1;
  }
  return out;
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

async function loadWorkspace() {
  const packageEntries = await readDirectory(PACKAGES_ROOT);
  const isolatedPackages: IsolatedPackage[] = [];
  const concreteAdapters: {
    dir: string;
    name: string;
    adapterId: string;
    displayName?: string;
  }[] = [];

  for (const entry of packageEntries) {
    if (!entry.isDirectory()) continue;
    const manifest = await readJson<Manifest>(join(PACKAGES_ROOT, entry.name, 'package.json'));
    if (!manifest.name) continue;
    const isConcreteAdapter = entry.name.startsWith(CONCRETE_ADAPTER_DIR_PREFIX);
    if (isConcreteAdapter) {
      const adapterManifest = await readJson<AdapterManifest>(
        join(PACKAGES_ROOT, entry.name, 'dirijen.adapter.json'),
      ).catch(() => ({} as AdapterManifest));
      concreteAdapters.push({
        dir: entry.name,
        name: manifest.name,
        adapterId: entry.name.slice(CONCRETE_ADAPTER_DIR_PREFIX.length),
        ...(adapterManifest.displayName === undefined
          ? {}
          : { displayName: adapterManifest.displayName }),
      });
      continue;
    }
    isolatedPackages.push({ dir: entry.name, name: manifest.name });
  }

  const pluginEntries = await readDirectory(PLUGINS_ROOT);
  const plugins: { dir: string; id: string; name: string; displayName?: string }[] = [];
  for (const entry of pluginEntries) {
    if (!entry.isDirectory()) continue;
    const pluginManifest = await readJson<PluginManifest>(join(PLUGINS_ROOT, entry.name, 'dirijen.plugin.json'));
    const packageManifest = await readJson<Manifest>(join(PLUGINS_ROOT, entry.name, 'package.json'));
    if (!pluginManifest.id || !packageManifest.name) continue;
    plugins.push({
      dir: entry.name,
      id: pluginManifest.id,
      name: packageManifest.name,
      ...(pluginManifest.displayName === undefined ? {} : { displayName: pluginManifest.displayName }),
    });
  }

  return { isolatedPackages, concreteAdapters, plugins };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function scanManifests(
  workspace: Awaited<ReturnType<typeof loadWorkspace>>,
): Promise<string[]> {
  const offenders: string[] = [];
  const concretePackageNames = new Map<string, string>();
  for (const adapter of workspace.concreteAdapters) {
    concretePackageNames.set(adapter.name, `concrete adapter package ${adapter.name}`);
  }
  for (const plugin of workspace.plugins) {
    concretePackageNames.set(plugin.name, `plugin package ${plugin.name}`);
  }

  for (const pkg of workspace.isolatedPackages) {
    const manifestPath = join(PACKAGES_ROOT, pkg.dir, 'package.json');
    const manifest = await readJson<Record<string, unknown>>(manifestPath);
    const file = relative(ROOT, manifestPath);
    const allowedLayerDeps = LAYER_DEPENDENCIES[pkg.dir];
    if (allowedLayerDeps === undefined) {
      offenders.push(`${file}: built-in package '${pkg.name}' is missing from the layer dependency table`);
    } else {
      const dependencies = manifest['dependencies'];
      if (dependencies !== null && typeof dependencies === 'object' && !Array.isArray(dependencies)) {
        for (const name of Object.keys(dependencies)) {
          if (name.startsWith('@dirijen/') && !allowedLayerDeps.includes(name)) {
            offenders.push(
              `${file}: dependency '${name}' violates the declared layer table for '${pkg.dir}'`,
            );
          }
        }
      }
    }
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest[field];
      if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) continue;
      for (const name of Object.keys(deps)) {
        const known = concretePackageNames.get(name);
        if (known) {
          offenders.push(`${file}: ${field} references ${known}`);
          continue;
        }
        if (name.startsWith('@dirijen/adapter-')) {
          offenders.push(`${file}: ${field} references concrete adapter package ${name}`);
        }
        if (name.startsWith('@dirijen-plugins/')) {
          offenders.push(`${file}: ${field} references plugin package ${name}`);
        }
      }
    }
  }
  return offenders;
}

async function scanSource(
  workspace: Awaited<ReturnType<typeof loadWorkspace>>,
): Promise<string[]> {
  const offenders: string[] = [];
  const adapterPackageNames = workspace.concreteAdapters.map((adapter) => adapter.name);
  const adapterDirs = workspace.concreteAdapters.map((adapter) => adapter.dir);
  const adapterIds = workspace.concreteAdapters.map((adapter) => adapter.adapterId);
  const pluginIds = workspace.plugins.map((plugin) => plugin.id);
  const pluginPackageNames = workspace.plugins.map((plugin) => plugin.name);

  const importPattern =
    /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g;
  const adapterBranchPatterns = adapterIds.map(
    (id) => new RegExp(`\\badapter\\.id\\s*(?:===?|!==?)\\s*['"\`]${escapeRegExp(id)}['"\`]`),
  );
  const pluginLiteralPatterns = pluginIds.map(
    (id) => new RegExp(`['"\`]${escapeRegExp(id)}['"\`]`),
  );
  const pluginPathPatterns = workspace.plugins.map((plugin) => ({
    label: plugin.id,
    pattern: new RegExp(
      `(?:^|[/\\\\])plugins[/\\\\]${escapeRegExp(plugin.dir)}(?=[/\\\\'"\u0060]|$)`,
    ),
  }));
  const pluginDisplayPatterns = workspace.plugins
    .filter((plugin) => plugin.displayName !== undefined)
    .map((plugin) => ({
      id: plugin.id,
      pattern: new RegExp(`['"\`]${escapeRegExp(plugin.displayName ?? '')}['"\`]`),
    }));
  const adapterDisplayPatterns = workspace.concreteAdapters
    .filter((adapter) => adapter.displayName !== undefined)
    .map((adapter) => ({
      id: adapter.adapterId,
      pattern: new RegExp(
        `(?:^|[^A-Za-z0-9])${escapeRegExp(adapter.displayName ?? '')}(?:[^A-Za-z0-9]|$)`,
      ),
    }));

  for (const pkg of workspace.isolatedPackages) {
    const packageRoot = join(PACKAGES_ROOT, pkg.dir);
    const files = await walkFiles(
      packageRoot,
      (path) => SOURCE_EXTENSIONS.test(path) || STYLE_EXTENSIONS.test(path),
      { skipTests: true },
    );

    for (const filePath of files) {
      const isCss = STYLE_EXTENSIONS.test(filePath);
      const raw = await readFile(filePath, 'utf8');
      const source = stripComments(raw, isCss);
      const rel = relative(ROOT, filePath);

      for (const match of source.matchAll(importPattern)) {
        const spec = match[1] ?? '';
        const line = lineAt(source, match.index ?? 0);
        if (spec.startsWith('@dirijen/adapter-')) {
          const known = adapterPackageNames.find((name) => spec === name || spec.startsWith(`${name}/`));
          if (known || spec.startsWith('@dirijen/adapter-')) {
            offenders.push(`${rel}:${line} imports concrete adapter specifier '${spec}'`);
          }
        }
        if (spec.startsWith('@dirijen-plugins/')) {
          offenders.push(`${rel}:${line} imports plugin package specifier '${spec}'`);
        }
        if (adapterDirs.some((dir) => spec.split('/').includes(dir))) {
          offenders.push(`${rel}:${line} imports concrete adapter path '${spec}'`);
        }
        for (const plugin of workspace.plugins) {
          if (
            spec === plugin.name ||
            spec.startsWith(`${plugin.name}/`) ||
            spec.split(/[/\\]/).includes(plugin.dir)
          ) {
            offenders.push(`${rel}:${line} imports concrete plugin '${plugin.id}'`);
          }
        }
      }

      for (const name of [...adapterPackageNames, ...pluginPackageNames]) {
        const pattern = new RegExp(`['"\`]${escapeRegExp(name)}['"\`]`);
        const match = pattern.exec(source);
        if (match) {
          offenders.push(
            `${rel}:${lineAt(source, match.index)} references concrete package '${name}'`,
          );
        }
      }

      for (const [index, pattern] of adapterBranchPatterns.entries()) {
        const match = pattern.exec(source);
        if (match) {
          offenders.push(
            `${rel}:${lineAt(source, match.index)} branches on adapter id '${adapterIds[index]}'`,
          );
        }
      }

      for (const [index, pattern] of pluginLiteralPatterns.entries()) {
        const match = pattern.exec(source);
        if (match) {
          offenders.push(
            `${rel}:${lineAt(source, match.index)} hardcodes plugin id '${pluginIds[index]}'`,
          );
        }
      }

      for (const plugin of workspace.plugins) {
        if (!isCss) continue;
        const tokenPattern = new RegExp(
          `(?:^|[^A-Za-z0-9_-])${escapeRegExp(plugin.id)}(?:[^A-Za-z0-9_-]|$)`,
        );
        const match = tokenPattern.exec(source);
        if (match) {
          offenders.push(`${rel}:${lineAt(source, match.index)} styles plugin '${plugin.id}' in built-in CSS`);
        }
      }

      for (const { id, pattern } of pluginPathPatterns) {
        const match = pattern.exec(source);
        if (match) {
          offenders.push(`${rel}:${lineAt(source, match.index)} references plugin path 'plugins/${id}'`);
        }
      }

      for (const { id, pattern } of pluginDisplayPatterns) {
        const match = pattern.exec(source);
        if (match) {
          offenders.push(`${rel}:${lineAt(source, match.index)} hardcodes plugin display name '${id}'`);
        }
      }

      for (const { id, pattern } of adapterDisplayPatterns) {
        const match = pattern.exec(raw);
        if (match) {
          offenders.push(
            `${rel}:${lineAt(raw, match.index)} names concrete harness display name for '${id}'`,
          );
        }
      }
    }
  }
  return offenders;
}

async function scanTests(workspace: Awaited<ReturnType<typeof loadWorkspace>>): Promise<string[]> {
  const offenders: string[] = [];
  const concretePackageNames = [
    ...workspace.concreteAdapters.map((adapter) => ({ name: adapter.name, label: `adapter '${adapter.adapterId}'` })),
    ...workspace.plugins.map((plugin) => ({ name: plugin.name, label: `plugin '${plugin.id}'` })),
  ];
  const concreteDirs = [
    ...workspace.concreteAdapters.map((adapter) => ({ dir: adapter.dir, label: `adapter '${adapter.adapterId}'` })),
    ...workspace.plugins.map((plugin) => ({ dir: plugin.dir, label: `plugin '${plugin.id}'` })),
  ];

  for (const pkg of workspace.isolatedPackages) {
    const testRoot = join(PACKAGES_ROOT, pkg.dir, 'test');
    const files = await walkFiles(
      testRoot,
      (path) => SOURCE_EXTENSIONS.test(path),
      { skipTests: false },
    );
    for (const filePath of files) {
      if (!TEST_EXTENSIONS.test(filePath)) continue;
      const raw = await readFile(filePath, 'utf8');
      const source = stripComments(raw);
      const rel = relative(ROOT, filePath);

      for (const entry of concretePackageNames) {
        const pattern = new RegExp(`['"\`]${escapeRegExp(entry.name)}(?:/[^'"\`]*)?['"\`]`);
        const match = pattern.exec(source);
        if (match) {
          offenders.push(`${rel}:${lineAt(source, match.index)} depends on concrete ${entry.label} package '${entry.name}'`);
        }
      }

      for (const entry of concreteDirs) {
        const pattern = new RegExp(
          `(?:[/\\\\]|\\.\\.)${escapeRegExp(entry.dir)}(?=[/\\\\'"\u0060]|$)`,
        );
        const match = pattern.exec(source);
        if (match) {
          offenders.push(`${rel}:${lineAt(source, match.index)} reads concrete ${entry.label} directory '${entry.dir}'`);
        }
        const pluginPathPattern = new RegExp(
          `plugins[/\\\\]${escapeRegExp(entry.dir)}(?=[/\\\\'"\u0060]|$)`,
        );
        if (entry.label.startsWith('plugin')) {
          const pluginMatch = pluginPathPattern.exec(source);
          if (pluginMatch) {
            offenders.push(`${rel}:${lineAt(source, pluginMatch.index)} reads concrete ${entry.label} fixture path`);
          }
        }
      }
    }
  }
  return offenders;
}

const workspace = await loadWorkspace();
const offenders = [
  ...(await scanManifests(workspace)),
  ...(await scanSource(workspace)),
  ...(await scanTests(workspace)),
];

if (offenders.length > 0) {
  console.error('Built-in isolation violations:\n');
  for (const offender of [...new Set(offenders)].sort()) console.error(`  - ${offender}`);
  console.error(
    '\nBuilt-in packages must not reference concrete adapter/plugin implementations. Use manifest/directory discovery and shared contracts instead.',
  );
  process.exit(1);
}

console.log(
  `Built-in isolation OK: ${workspace.isolatedPackages.length} built-in packages checked against ${workspace.concreteAdapters.length} concrete adapters and ${workspace.plugins.length} plugins.`,
);
