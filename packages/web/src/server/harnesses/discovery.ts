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
 *   builtin   — installed/workspace wrapper packages discovered by convention (unless disabled)
 *
 * A package declares itself with `dirijen.adapter.json` or
 * `package.json#dirijenAdapter`; a bare `.ts`/`.mjs` file is a legal
 * zero-manifest harness too, and gets an id from its filename.
 */

import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonText } from '@dirijen/platform';
import { type FileEntry, type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { type AdapterSource, isRecord } from '@dirijen/protocol';
import {
  ADAPTER_SOURCE_RANK,
  type DirijenAdapterManifest,
  isAdapterManifest,
  validateAdapterManifest,
} from '@dirijen/web-sdk/adapters';
import { isPathInside } from '../files/fs-safety.ts';
import {
  EntryMissingError,
  type HarnessDiscoveryFailure,
  ManifestParseError,
  ManifestReadError,
  ManifestSchemaError,
} from './errors.ts';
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

type DiscoveryDiagnosticSink = (error: HarnessDiscoveryFailure) => void;

type JsonReadResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: ManifestReadError | ManifestParseError };

async function readJsonDetailed(path: string, fs: FileSystem): Promise<JsonReadResult> {
  let raw: string;
  try {
    raw = await fs.readFile(path, 'utf8');
  } catch (cause) {
    return { ok: false, error: new ManifestReadError({ path, cause }) };
  }
  try {
    return { ok: true, value: parseJsonText(raw) };
  } catch (cause) {
    return { ok: false, error: new ManifestParseError({ path, cause }) };
  }
}

function isNotFoundError(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code?: unknown }).code === 'ENOENT'
  );
}

function manifestSchemaReason(candidate: unknown): string {
  if (!isRecord(candidate)) return 'expected a JSON object';
  const problems = validateAdapterManifest(candidate);
  return problems.length > 0
    ? `missing or invalid fields: ${problems.join('; ')}`
    : 'manifest failed validation';
}

async function isDirectory(path: string, fs: FileSystem): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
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
  fs: FileSystem,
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
    const info = await fs.stat(path).catch(() => null);
    if (info?.isFile()) return path;
  }
  return null;
}

/** Read a manifest from `dirijen.adapter.json`, else `package.json#dirijenAdapter`. */
export async function readAdapterManifest(
  root: string,
  onDiagnostic?: DiscoveryDiagnosticSink,
  fs: FileSystem = nodeFileSystem,
): Promise<{ manifest: DirijenAdapterManifest | null; pkg: Record<string, unknown> | null }> {
  const pkgPath = join(root, 'package.json');
  const pkgResult = await readJsonDetailed(pkgPath, fs);
  let pkg: Record<string, unknown> | null = null;
  if (pkgResult.ok) {
    pkg = isRecord(pkgResult.value) ? pkgResult.value : null;
  } else if (pkgResult.error._tag === 'ManifestParseError' || !isNotFoundError(pkgResult.error.cause)) {
    onDiagnostic?.(pkgResult.error);
  }

  const manifestPath = join(root, MANIFEST_FILE);
  const hasManifestFile = await fs
    .stat(manifestPath)
    .then((info) => info.isFile())
    .catch(() => false);
  if (hasManifestFile) {
    const parsedResult = await readJsonDetailed(manifestPath, fs);
    if (!parsedResult.ok) {
      onDiagnostic?.(parsedResult.error);
      return { manifest: null, pkg };
    }
    const parsed = parsedResult.value;
    const candidate = isRecord(parsed) && isRecord(parsed['manifest']) ? parsed['manifest'] : parsed;
    if (isRecord(candidate) && isAdapterManifest(candidate)) {
      return { manifest: candidate, pkg };
    }
    onDiagnostic?.(new ManifestSchemaError({ path: manifestPath, reason: manifestSchemaReason(candidate) }));
    return { manifest: null, pkg };
  }

  const declared = pkg?.[PACKAGE_MANIFEST_KEY];
  if (declared !== undefined) {
    if (isRecord(declared) && isAdapterManifest(declared)) {
      return { manifest: declared, pkg };
    }
    onDiagnostic?.(
      new ManifestSchemaError({
        path: `${pkgPath}#${PACKAGE_MANIFEST_KEY}`,
        reason: manifestSchemaReason(declared),
      }),
    );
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
  onDiagnostic?: DiscoveryDiagnosticSink,
  fs: FileSystem = nodeFileSystem,
): Promise<DiscoveredHarness | null> {
  const info = await fs.stat(path).catch(() => null);
  if (info === null) return null;

  if (info.isFile()) {
    if (!isModuleFile(path)) return null;
    const root = dirname(path);
    const { manifest, pkg } = await readAdapterManifest(root, onDiagnostic, fs);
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
  const { manifest, pkg } = await readAdapterManifest(path, onDiagnostic, fs);
  const entryFromManifest = manifest?.entry === undefined ? null : resolve(path, manifest.entry);
  const entryPath = entryFromManifest ?? (await resolvePackageEntry(path, pkg, fs));
  if (entryPath === null || (await fs.stat(entryPath).catch(() => null)) === null) {
    if (manifest !== null) onDiagnostic?.(new EntryMissingError({ root: path }));
    return null;
  }

  const id =
    manifest?.id ?? (typeof pkg?.['name'] === 'string' ? toAdapterId(pkg['name']) : toAdapterId(path));
  return { id, root: path, source, manifest, entryPath, version: versionOf(pkg, manifest) };
}

async function discoverInSource(
  source: HarnessSource,
  onDiagnostic: DiscoveryDiagnosticSink | undefined,
  fs: FileSystem,
): Promise<DiscoveredHarness[]> {
  const found: DiscoveredHarness[] = [];
  const direct = await describeHarnessPath(source.dir, source.type, onDiagnostic, fs);
  if (direct !== null) return [direct];

  if (!(await isDirectory(source.dir, fs))) return found;
  const entries: FileEntry[] = await fs.readdir(source.dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const candidate = await describeHarnessPath(join(source.dir, entry.name), source.type, onDiagnostic, fs);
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
 * A discovered `adapter-*` package is a registerable wrapper only when it declares
 * a valid adapter manifest (`dirijen.adapter.json` or `package.json#dirijenAdapter`)
 * and does not opt out via `"dirijenExample": true`.
 *
 * Checking for a manifest keeps shared library packages (e.g. helper toolkits
 * under `packages/adapter-*`) from being discovered as broken harnesses.
 */
async function isBuiltinAdapterPackage(
  dir: string,
  onDiagnostic: DiscoveryDiagnosticSink | undefined,
  fs: FileSystem,
): Promise<boolean> {
  const { manifest, pkg } = await readAdapterManifest(dir, onDiagnostic, fs);
  if (pkg?.['dirijenExample'] === true) return false;
  return manifest !== null;
}

/**
 * Wrapper packages discovered alongside the host.
 *
 * In a monorepo checkout they are sibling workspaces (`packages/adapter-*`); in
 * an installed app they are `node_modules/@dirijen/adapter-*`. Both are scanned
 * because both layouts are real, and neither is assumed.
 */
async function builtinCandidates(
  root: string,
  onDiagnostic: DiscoveryDiagnosticSink | undefined,
  fs: FileSystem,
): Promise<string[]> {
  const dirs: string[] = [];
  const packages = join(root, 'packages');
  for (const entry of await fs.readdir(packages, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !isWrapperPackageName(entry.name)) continue;
    const dir = join(packages, entry.name);
    if (!(await isBuiltinAdapterPackage(dir, onDiagnostic, fs))) continue;
    dirs.push(dir);
  }
  const scoped = join(root, 'node_modules', '@dirijen');
  for (const entry of await fs.readdir(scoped, { withFileTypes: true }).catch(() => [])) {
    if (!isWrapperPackageName(entry.name)) continue;
    const dir = join(scoped, entry.name);
    if (!(await isBuiltinAdapterPackage(dir, onDiagnostic, fs))) continue;
    dirs.push(dir);
  }
  return dirs;
}

/**
 * The directory installed/workspace wrappers are scanned from.
 *
 * `cwd` is the user's project, which is frequently BELOW the host root (a
 * monorepo package, an app subdirectory). Walking up finds the layout the host
 * actually shipped in without hardcoding either convention, and stops as soon as
 * a scan would yield something.
 */
const HOST_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export async function findBuiltinRoot(
  start: string,
  hostRoot = HOST_PACKAGE_ROOT,
  onDiagnostic?: DiscoveryDiagnosticSink,
  fs: FileSystem = nodeFileSystem,
): Promise<string> {
  // Check caller `cwd` ancestors first so an embedded/local workspace overrides,
  // then fall back to where `@dirijen/web` itself is installed.
  for (const seed of [start, hostRoot]) {
    let dir = resolve(seed);
    for (let depth = 0; depth < 4; depth += 1) {
      if ((await builtinCandidates(dir, onDiagnostic, fs)).length > 0) return dir;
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
  /** `--no-default-adapters`: skip the builtin discovery scope. */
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
 * wins. A local BYO harness therefore beats an installed wrapper of the same id,
 * which is the whole point of the precedence table.
 */
export async function discoverHarnesses(
  sources: readonly HarnessSource[],
  options: {
    readonly cwd?: string;
    readonly noDefaultAdapters?: boolean;
    readonly onDiagnostic?: DiscoveryDiagnosticSink;
    readonly fs?: FileSystem;
  } = {},
): Promise<DiscoveredHarness[]> {
  const fs = options.fs ?? nodeFileSystem;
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
    for (const candidate of await discoverInSource(source, options.onDiagnostic, fs)) keep(candidate);
  }

  if (options.noDefaultAdapters !== true) {
    const builtinRoot = await findBuiltinRoot(
      options.cwd ?? process.cwd(),
      HOST_PACKAGE_ROOT,
      options.onDiagnostic,
      fs,
    );
    for (const dir of await builtinCandidates(builtinRoot, options.onDiagnostic, fs)) {
      const candidate = await describeHarnessPath(dir, 'builtin', options.onDiagnostic, fs);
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
