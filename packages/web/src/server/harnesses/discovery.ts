/**
 * Harness discovery — five tiers, no code execution.
 *
 * Discovery only stats and reads JSON. Nothing is imported here, so a hostile
 * package cannot run during a scan. The tiers exist so precedence is a TABLE
 * (`ADAPTER_SOURCE_RANK`) rather than the order someone happened to call a
 * function in:
 *
 *   cli       — `--adapter <specifier>` / `--adapter-dir <dir>` / `DIRIJEN_ADAPTERS`
 *   workspace — `<cwd>/adapters`, `<cwd>/.dirijen/adapters`
 *   user      — `~/.dirijen/adapters` (also where UI installs land)
 *   npm       — `node_modules/@dirijen/adapter-*` (treated as a user install)
 *   builtin   — wrapper packages shipped with the host (unless disabled)
 *
 * A package declares itself with `dirijen.adapter.json` or
 * `package.json#dirijenAdapter`; a bare `.ts`/`.mjs` file is a legal
 * zero-manifest harness too, and gets an id from its filename.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterSource } from '@dirijen/protocol';
import {
  ADAPTER_SOURCE_RANK,
  type DirijenAdapterManifest,
  isAdapterManifest,
} from '@dirijen/web-sdk/adapters';
import { isPathInside } from '../files/fs-safety.ts';
import { isModuleFile } from './storage.ts';

export type HarnessSourceType = AdapterSource;

/** A root to scan, tagged with the tier that found it. */
export interface HarnessSource {
  readonly type: HarnessSourceType;
  /** The directory holding adapter subdirectories, or one module file. */
  readonly dir: string;
}

/** One harness candidate, fully resolved but NOT loaded. */
export interface DiscoveredHarness {
  readonly id: string;
  /** Package/installation root (the directory an icon path is relative to). */
  readonly root: string;
  readonly source: HarnessSourceType;
  /** The declared manifest, or `null` for a zero-manifest harness. */
  readonly manifest: DirijenAdapterManifest | null;
  /** Absolute path of the module that exports `createAdapter`. */
  readonly entryPath: string;
  readonly version: string;
}

const MANIFEST_FILE = 'dirijen.adapter.json';
const PACKAGE_MANIFEST_KEY = 'dirijenAdapter';
const DEFAULT_ENTRIES = [
  'src/index.ts',
  'src/index.mjs',
  'src/index.js',
  'index.ts',
  'index.mjs',
  'index.js',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Slug an arbitrary name into a legal adapter id. */
export function toAdapterId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/^dirijen-adapter-/, '')
    .replace(/^adapter-/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'adapter' : slug;
}

/** `package.json#version`, or a placeholder when there is none. */
function versionOf(pkg: Record<string, unknown> | null, manifest: DirijenAdapterManifest | null): string {
  if (manifest?.version !== undefined) return manifest.version;
  const declared = pkg?.['version'];
  return typeof declared === 'string' && declared.trim() !== '' ? declared : '0.0.0';
}

/** The module path a package exposes at its root export (`exports['.']`, `main`, or a convention). */
async function resolvePackageEntry(
  root: string,
  pkg: Record<string, unknown> | null,
): Promise<string | null> {
  const exported = pkg?.['exports'];
  const candidates: string[] = [];
  if (typeof exported === 'string') candidates.push(exported);
  if (isRecord(exported)) {
    const dot = exported['.'];
    if (typeof dot === 'string') candidates.push(dot);
    else if (isRecord(dot)) {
      for (const key of ['import', 'default', 'bun']) {
        const value = dot[key];
        if (typeof value === 'string') candidates.push(value);
      }
    }
  }
  const main = pkg?.['main'];
  if (typeof main === 'string') candidates.push(main);
  candidates.push(...DEFAULT_ENTRIES);

  for (const candidate of candidates) {
    const path = resolve(root, candidate);
    const info = await stat(path).catch(() => null);
    if (info?.isFile()) return path;
  }
  return null;
}

/** Read a manifest from `dirijen.adapter.json`, else `package.json#dirijenAdapter`. */
export async function readAdapterManifest(
  root: string,
): Promise<{ manifest: DirijenAdapterManifest | null; pkg: Record<string, unknown> | null }> {
  const pkgRaw = await readJson(join(root, 'package.json'));
  const pkg = isRecord(pkgRaw) ? pkgRaw : null;

  const manifestPath = join(root, MANIFEST_FILE);
  const hasManifestFile = await stat(manifestPath)
    .then((info) => info.isFile())
    .catch(() => false);
  if (hasManifestFile) {
    const parsed = await readJson(manifestPath);
    const candidate = isRecord(parsed) && isRecord(parsed['manifest']) ? parsed['manifest'] : parsed;
    if (isRecord(candidate) && isAdapterManifest(candidate)) {
      return { manifest: candidate, pkg };
    }
    return { manifest: null, pkg };
  }

  const declared = pkg?.[PACKAGE_MANIFEST_KEY];
  if (isRecord(declared) && isAdapterManifest(declared)) {
    return { manifest: declared, pkg };
  }
  return { manifest: null, pkg };
}

/**
 * One directory (or one module file) as a harness candidate.
 *
 * Exported because the manager describes a freshly-installed path the same way
 * discovery describes a scanned one; a second copy of this logic is how the two
 * would drift.
 */
export async function describeHarnessPath(
  path: string,
  source: HarnessSourceType,
): Promise<DiscoveredHarness | null> {
  const info = await stat(path).catch(() => null);
  if (info === null) return null;

  if (info.isFile()) {
    if (!isModuleFile(path)) return null;
    const root = dirname(path);
    const { manifest, pkg } = await readAdapterManifest(root);
    return {
      id: manifest?.id ?? toAdapterId(basename(path, extname(path))),
      root,
      source,
      manifest,
      entryPath: path,
      version: versionOf(pkg, manifest),
    };
  }

  if (!info.isDirectory()) return null;
  const { manifest, pkg } = await readAdapterManifest(path);
  const entryFromManifest = manifest?.entry === undefined ? null : resolve(path, manifest.entry);
  const entryPath = entryFromManifest ?? (await resolvePackageEntry(path, pkg));
  if (entryPath === null) return null;
  if ((await stat(entryPath).catch(() => null)) === null) return null;

  const id =
    manifest?.id ?? (typeof pkg?.['name'] === 'string' ? toAdapterId(pkg['name']) : toAdapterId(path));
  return { id, root: path, source, manifest, entryPath, version: versionOf(pkg, manifest) };
}

async function discoverInSource(source: HarnessSource): Promise<DiscoveredHarness[]> {
  const found: DiscoveredHarness[] = [];
  const direct = await describeHarnessPath(source.dir, source.type);
  if (direct !== null) return [direct];

  if (!(await isDirectory(source.dir))) return found;
  const entries = await readdir(source.dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const candidate = await describeHarnessPath(join(source.dir, entry.name), source.type);
    if (candidate !== null) found.push(candidate);
  }
  return found;
}

/**
 * Directory names a scanner should treat as wrapper packages.
 *
 * `adapter-example` used to be excluded by name, which meant a second sample could
 * not be added without editing this function. A package now opts out by declaring
 * `"dirijenExample": true` in its own `package.json`.
 */
function isWrapperPackageName(name: string): boolean {
  return name.startsWith('adapter-');
}

/**
 * A shipped `adapter-*` package is a registerable wrapper only when it declares
 * a valid adapter manifest (`dirijen.adapter.json` or `package.json#dirijenAdapter`)
 * and does not opt out via `"dirijenExample": true`.
 *
 * Checking for a manifest keeps shared library packages (e.g. helper toolkits
 * under `packages/adapter-*`) from being discovered as broken harnesses.
 */
async function isBuiltinAdapterPackage(dir: string): Promise<boolean> {
  const { manifest, pkg } = await readAdapterManifest(dir);
  if (pkg?.['dirijenExample'] === true) return false;
  return manifest !== null;
}

/**
 * Wrapper packages shipped alongside the host.
 *
 * In a monorepo checkout they are sibling workspaces (`packages/adapter-*`); in
 * an installed app they are `node_modules/@dirijen/adapter-*`. Both are scanned
 * because both layouts are real, and neither is assumed.
 */
async function builtinCandidates(root: string): Promise<string[]> {
  const dirs: string[] = [];
  const packages = join(root, 'packages');
  for (const entry of await readdir(packages, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !isWrapperPackageName(entry.name)) continue;
    const dir = join(packages, entry.name);
    if (!(await isBuiltinAdapterPackage(dir))) continue;
    dirs.push(dir);
  }
  const scoped = join(root, 'node_modules', '@dirijen');
  for (const entry of await readdir(scoped, { withFileTypes: true }).catch(() => [])) {
    if (!isWrapperPackageName(entry.name)) continue;
    const dir = join(scoped, entry.name);
    if (!(await isBuiltinAdapterPackage(dir))) continue;
    dirs.push(dir);
  }
  return dirs;
}

/**
 * The directory the shipped wrappers are scanned from.
 *
 * `cwd` is the user's project, which is frequently BELOW the host root (a
 * monorepo package, an app subdirectory). Walking up finds the layout the host
 * actually shipped in without hardcoding either convention, and stops as soon as
 * a scan would yield something.
 */
const HOST_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export async function findBuiltinRoot(start: string, hostRoot = HOST_PACKAGE_ROOT): Promise<string> {
  // Check caller `cwd` ancestors first so an embedded/local workspace overrides,
  // then fall back to where `@dirijen/web` itself is installed.
  for (const seed of [start, hostRoot]) {
    let dir = resolve(seed);
    for (let depth = 0; depth < 4; depth += 1) {
      if ((await builtinCandidates(dir)).length > 0) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return start;
}

export interface HarnessDiscoveryOptions {
  /** Working directory the workspace tiers are relative to. */
  readonly cwd: string;
  /** Home directory for the user tier. */
  readonly home: string;
  /** Explicit `--adapter` specifiers (absolute paths, relative paths, or package names). */
  readonly cliSpecs?: readonly string[];
  /** Explicit `--adapter-dir` directories. */
  readonly cliDirs?: readonly string[];
  /** `--no-default-adapters`: skip the shipped wrapper packages. */
  readonly noDefaultAdapters?: boolean;
}

/**
 * The discovery roots, in precedence order.
 *
 * Exported because the harness storage port needs to know which directory is the
 * managed user tier, and because a host may want to show "where do I put it?".
 */
export function defaultHarnessSources(options: HarnessDiscoveryOptions): HarnessSource[] {
  const sources: HarnessSource[] = [];
  for (const spec of options.cliSpecs ?? []) {
    sources.push({ type: 'cli', dir: isAbsolute(spec) ? spec : resolve(options.cwd, spec) });
  }
  for (const dir of options.cliDirs ?? []) {
    sources.push({ type: 'cli', dir: isAbsolute(dir) ? dir : resolve(options.cwd, dir) });
  }
  sources.push(
    { type: 'workspace', dir: join(options.cwd, 'adapters') },
    { type: 'workspace', dir: join(options.cwd, '.ansambel', 'adapters') },
    { type: 'user', dir: join(options.home, '.dirijen', 'adapters') },
  );
  return sources;
}

/**
 * Discover every harness, deduped by id with `ADAPTER_SOURCE_RANK` deciding who
 * wins. A local BYO harness therefore beats a shipped wrapper of the same id,
 * which is the whole point of the precedence table.
 */
export async function discoverHarnesses(
  sources: readonly HarnessSource[],
  options: { readonly cwd?: string; readonly noDefaultAdapters?: boolean } = {},
): Promise<DiscoveredHarness[]> {
  const byId = new Map<string, DiscoveredHarness>();

  const keep = (candidate: DiscoveredHarness): void => {
    const existing = byId.get(candidate.id);
    if (existing === undefined) {
      byId.set(candidate.id, candidate);
      return;
    }
    const existingRank = ADAPTER_SOURCE_RANK[existing.source];
    const candidateRank = ADAPTER_SOURCE_RANK[candidate.source];
    if (candidateRank < existingRank) byId.set(candidate.id, candidate);
  };

  for (const source of sources) {
    for (const candidate of await discoverInSource(source)) keep(candidate);
  }

  if (options.noDefaultAdapters !== true) {
    const builtinRoot = await findBuiltinRoot(options.cwd ?? process.cwd());
    for (const dir of await builtinCandidates(builtinRoot)) {
      const candidate = await describeHarnessPath(dir, 'builtin');
      if (candidate !== null) keep(candidate);
    }
  }

  return [...byId.values()].sort(
    (a, b) => ADAPTER_SOURCE_RANK[a.source] - ADAPTER_SOURCE_RANK[b.source] || a.id.localeCompare(b.id),
  );
}

/** Contained candidate path for a manifest-declared icon (callers verify existence async). */
export function resolveHarnessIcon(harness: DiscoveredHarness, which: 'light' | 'dark'): string | null {
  const declared = harness.manifest?.icons?.[which];
  if (declared === undefined) return null;
  const rootResolved = resolve(harness.root);
  const candidate = resolve(rootResolved, declared);
  return isPathInside(rootResolved, candidate) ? candidate : null;
}
