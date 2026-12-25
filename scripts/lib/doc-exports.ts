/**
 * Resolve documented API export claims against package manifests and source
 * exports.
 *
 * The resolver understands local `export { ... }`, `export type { ... }`,
 * declaration exports, `export * from './local.ts'`, and workspace package
 * re-exports. It is intentionally focused on public barrels/indexes so guard
 * scripts can verify README/doc claims without a full TypeScript program.
 */

import { posix } from 'node:path';
import { stripSourceComments } from './source.ts';

export interface ExportTarget {
  readonly label: string;
  readonly symbols: ReadonlySet<string>;
}

export interface ExportScanContext {
  resolvePackage(specifier: string): ExportTarget | undefined;
  resolveSource(repoPath: string): readonly ExportTarget[] | undefined;
  defaultPackageForDoc(docPath: string): ExportTarget | undefined;
}

export interface PackageManifestInfo {
  readonly name: string;
  readonly dir: string;
  readonly exports: Readonly<Record<string, string>>;
}

export interface ExportResolverInput {
  readonly sources: Readonly<Record<string, string>>;
  readonly manifests: readonly PackageManifestInfo[];
}

export function normalizeDocPath(path: string): string {
  const normalized = posix.normalize(path.replace(/\\/g, '/')).replace(/^\.\//, '');
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

export function docPackageDir(docPath: string): string | undefined {
  const match = /^((?:packages|plugins)\/[^/]+)\//.exec(normalizeDocPath(docPath));
  return match?.[1];
}

function resolveRelativeSource(
  fromFile: string,
  specifier: string,
  sources: Readonly<Record<string, string>>,
): string | undefined {
  const base = normalizeDocPath(posix.join(posix.dirname(fromFile), specifier));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    posix.join(base, 'index.ts'),
    posix.join(base, 'index.tsx'),
    posix.join(base, 'index.js'),
  ];
  return candidates.find((candidate) => Object.hasOwn(sources, candidate));
}

function resolvePackageTarget(
  specifier: string,
  manifests: readonly PackageManifestInfo[],
  sources: Readonly<Record<string, string>>,
): string | undefined {
  const manifest = manifests.find(
    (candidate) => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`),
  );
  if (manifest === undefined) return undefined;
  const subpath = specifier === manifest.name ? '.' : `./${specifier.slice(manifest.name.length + 1)}`;
  const target = manifest.exports[subpath];
  if (target === undefined) return undefined;
  const normalized = normalizeDocPath(posix.join(manifest.dir, target.replace(/^\.\//, '')));
  if (Object.hasOwn(sources, normalized)) return normalized;
  return resolveRelativeSource(
    `${manifest.dir}/__entry__.ts`,
    `./${posix.relative(manifest.dir, normalized)}`,
    sources,
  );
}

function parseExportedSymbols(
  filePath: string,
  sources: Readonly<Record<string, string>>,
  manifests: readonly PackageManifestInfo[],
  cache: Map<string, Set<string>>,
  stack: Set<string>,
): Set<string> {
  const cached = cache.get(filePath);
  if (cached !== undefined) return cached;
  const source = sources[filePath];
  if (source === undefined) return new Set();
  if (stack.has(filePath)) return new Set();
  stack.add(filePath);

  const commentFree = stripSourceComments(source);
  const symbols = new Set<string>();
  const mergeFile = (specifier: string): void => {
    let target: string | undefined;
    if (specifier.startsWith('.')) {
      target = resolveRelativeSource(filePath, specifier, sources);
    } else {
      target = resolvePackageTarget(specifier, manifests, sources);
    }
    if (target === undefined) return;
    for (const symbol of parseExportedSymbols(target, sources, manifests, cache, stack)) {
      symbols.add(symbol);
    }
  };

  for (const match of commentFree.matchAll(
    /^\s*export\s+(?:type\s+)?\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?from\s*['"]([^'"]+)['"]/gm,
  )) {
    const alias = match[1];
    const specifier = match[2] ?? '';
    if (alias !== undefined) symbols.add(alias);
    else mergeFile(specifier);
  }

  for (const match of commentFree.matchAll(
    /^\s*export\s+(?:type\s+)?\{([\s\S]*?)\}\s*(?:from\s*['"]([^'"]+)['"])?/gm,
  )) {
    const body = match[1] ?? '';
    for (const rawItem of body.split(',')) {
      let item = rawItem.trim();
      if (item === '') continue;
      item = item.replace(/^type\s+/, '');
      const nameMatch = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(item);
      if (nameMatch === null) continue;
      const exportedName = nameMatch[2] ?? nameMatch[1];
      if (exportedName !== undefined) symbols.add(exportedName);
    }
  }

  for (const match of commentFree.matchAll(
    /^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    const name = match[1];
    if (name !== undefined) symbols.add(name);
  }

  for (const match of commentFree.matchAll(
    /^\s*export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    const name = match[1];
    if (name !== undefined) symbols.add(name);
  }

  if (/^\s*export\s+default\b/m.test(commentFree)) symbols.add('default');

  stack.delete(filePath);
  cache.set(filePath, symbols);
  return symbols;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${escaped}$`);
}

export function claimMatchesExport(symbol: string, symbols: ReadonlySet<string>): boolean {
  if (!symbol.includes('*')) return symbols.has(symbol);
  const regex = globToRegExp(symbol);
  for (const candidate of symbols) {
    if (regex.test(candidate)) return true;
  }
  return false;
}

export function createExportScanContext(input: ExportResolverInput): ExportScanContext {
  const sources: Record<string, string> = {};
  for (const [path, source] of Object.entries(input.sources)) {
    sources[normalizeDocPath(path)] = source;
  }
  const manifests = input.manifests;
  const cache = new Map<string, Set<string>>();
  const symbolsFor = (filePath: string): ExportTarget => ({
    label: filePath,
    symbols: parseExportedSymbols(filePath, sources, manifests, cache, new Set()),
  });
  const resolvePackage = (specifier: string): ExportTarget | undefined => {
    const target = resolvePackageTarget(specifier, manifests, sources);
    if (target === undefined) return undefined;
    return { label: specifier, symbols: symbolsFor(target).symbols };
  };
  return {
    resolvePackage,
    resolveSource(repoPath: string): readonly ExportTarget[] | undefined {
      const normalized = normalizeDocPath(repoPath);
      if (!normalized.includes('*')) {
        if (!Object.hasOwn(sources, normalized)) return undefined;
        return [symbolsFor(normalized)];
      }
      const regex = globToRegExp(normalized);
      const files = Object.keys(sources)
        .filter((file) => regex.test(file))
        .sort();
      if (files.length === 0) return undefined;
      return files.map((file) => symbolsFor(file));
    },
    defaultPackageForDoc(docPath: string): ExportTarget | undefined {
      const match = /^((?:packages|plugins)\/[^/]+)\//.exec(normalizeDocPath(docPath));
      if (match === null) return undefined;
      const manifest = manifests.find((candidate) => candidate.dir === match[1]);
      if (manifest === undefined) return undefined;
      return resolvePackage(manifest.name);
    },
  };
}
