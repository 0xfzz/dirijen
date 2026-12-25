/**
 * Single adapter loader and discovery port for the CLI.
 *
 * Explicit specifiers (`--adapter` / `DIRIJEN_ADAPTERS`) load once; optional
 * adapter directories are discovered from configured roots plus (by default)
 * the workspace/user/installed-package locations. Modules are cached by
 * canonical import target and adapters are deduplicated by id, so the daemon
 * never imports the same adapter twice. Discovery failures are reported through
 * `onFailure` instead of being swallowed.
 */

import {
  type AdapterModuleShape,
  importAdapterModule,
  invalidAdapterExportMessage,
  resolveAdapterExports,
} from '@dirijen/exec';
import { readJsonFile as readPlatformJsonFile, resolveContainedEntry } from '@dirijen/platform';
import { STATE_DIR_NAME, WORKSPACE_DIR_NAME } from '@dirijen/platform/config';
import { readdir, realpath, stat } from '@dirijen/platform/fs';
import { type AgentAdapter, errorMessage } from '@dirijen/protocol';
import { isAdapterDirectory, isPathSpecifier, pickPackageEntry } from './wrapper-spec.ts';

export interface Wrappers {
  adapters: AgentAdapter[];
}

export interface AdapterFailure {
  /** Specifier or directory that failed to load. */
  readonly source: string;
  readonly error: unknown;
  readonly message: string;
}

export type AdapterFailureReporter = (failure: AdapterFailure) => void;

export interface AdapterPathPort {
  isAbsolute(path: string): boolean;
  resolve(...parts: string[]): string;
  join(...parts: string[]): string;
  dirname(path: string): string;
}

export interface AdapterLoaderPlatform {
  readonly path: AdapterPathPort;
  cwd(): string;
  homedir(): string;
  /** Default entry path used for ancestor package discovery. */
  defaultEntryPath(): string;
}

export interface AdapterLoaderOptions {
  readonly platform: AdapterLoaderPlatform;
  readonly cwd?: string;
  readonly home?: string;
  readonly cliEntryPath?: string;
  /** Extra roots scanned for adapter directories (directories or parent folders). */
  readonly roots?: readonly string[];
  /** Include default workspace/user/package discovery roots (default `true`). */
  readonly includeDefaultRoots?: boolean;
  /** Ancestor levels scanned for `packages/adapter-*` and `node_modules/@dirijen/adapter-*`. */
  readonly ancestorDepth?: number;
  /** Discovery failure sink; defaults to `console.warn`. */
  readonly onFailure?: AdapterFailureReporter | undefined;
}

export interface AdapterDiscoverOptions {
  readonly explicitSpecifiers?: readonly string[] | undefined;
  readonly roots?: readonly string[] | undefined;
}

export interface AdapterLoadOptions extends AdapterDiscoverOptions {
  readonly discover?: boolean | undefined;
}

export interface LoadReadOnlyAdaptersOptions {
  readonly explicitSpecifiers?: readonly string[] | undefined;
  readonly cwd?: string;
  readonly home?: string;
  readonly cliEntryPath?: string;
  readonly roots?: readonly string[];
  readonly includeDefaultRoots?: boolean;
  readonly ancestorDepth?: number;
  readonly onFailure?: AdapterFailureReporter | undefined;
}

function defaultReportFailure(failure: AdapterFailure): void {
  console.warn(`dirijen: skipped adapter ${failure.source}: ${failure.message}`);
}

function failureOf(source: string, error: unknown): AdapterFailure {
  return { source, error, message: errorMessage(error) };
}

/** Deduplicate adapters by id, preserving first-seen order. */
export function dedupeAdapters(adapters: readonly AgentAdapter[]): AgentAdapter[] {
  const byId = new Map<string, AgentAdapter>();
  for (const adapter of adapters) {
    if (!byId.has(adapter.id)) byId.set(adapter.id, adapter);
  }
  return [...byId.values()];
}

async function readJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readPlatformJsonFile(path);
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface ResolvedSpecifier {
  readonly importTarget: string;
  /** Canonical directory when the specifier points at a directory. */
  readonly directory?: string;
}

/** Resolve a path against `cwd` (expanding directories via manifest/package entry); leave package names to Node. */
async function resolveSpecifierTarget(
  specifier: string,
  cwd: string,
  path: AdapterPathPort,
): Promise<ResolvedSpecifier> {
  if (!isPathSpecifier(specifier)) return { importTarget: specifier };

  const target = path.resolve(cwd, specifier);
  const info = await stat(target).catch(() => null);
  if (!info?.isDirectory()) return { importTarget: target };
  const directory = await realpath(target).catch(() => target);

  const manifest = await readJsonFile(path.join(target, 'dirijen.adapter.json'));
  const pkg = manifest ? null : await readJsonFile(path.join(target, 'package.json'));
  const relEntry =
    manifest && typeof manifest['entry'] === 'string'
      ? manifest['entry']
      : pkg
        ? pickPackageEntry(pkg)
        : undefined;

  if (relEntry) {
    const resolvedEntry = resolveContainedEntry(target, relEntry);
    if (resolvedEntry === null) {
      throw new Error(`${specifier}: entry path '${relEntry}' escapes the adapter directory`);
    }
    return { importTarget: resolvedEntry, directory };
  }

  for (const fallback of ['index.ts', 'index.mjs', 'index.js']) {
    const resolvedEntry = resolveContainedEntry(target, fallback);
    if (resolvedEntry !== null) return { importTarget: resolvedEntry, directory };
  }

  throw new Error(`${specifier}: directory has no dirijen.adapter.json, package.json entry, or index file`);
}

async function isNonExampleAdapterDir(dir: string, path: AdapterPathPort): Promise<boolean> {
  const pkg = await readJsonFile(path.join(dir, 'package.json'));
  const manifest = await readJsonFile(path.join(dir, 'dirijen.adapter.json'));
  let hasIndexFile = false;
  for (const fallback of ['index.ts', 'index.mjs', 'index.js']) {
    hasIndexFile = await stat(path.join(dir, fallback)).then(
      (s) => s.isFile(),
      () => false,
    );
    if (hasIndexFile) break;
  }
  return isAdapterDirectory(pkg, manifest, hasIndexFile);
}

async function collectAdapterDirs(
  parentDir: string,
  prefix: string,
  out: string[],
  path: AdapterPathPort,
): Promise<void> {
  const entries = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (prefix !== '' && !entry.name.startsWith(prefix)) continue;
    const candidate = path.join(parentDir, entry.name);
    if (await isNonExampleAdapterDir(candidate, path)) out.push(candidate);
  }
}

async function collectConfiguredRoot(root: string, out: string[], path: AdapterPathPort): Promise<void> {
  const resolved = path.resolve(root);
  if (await isNonExampleAdapterDir(resolved, path)) out.push(resolved);
  await collectAdapterDirs(resolved, '', out, path);
}

export class AdapterLoader {
  readonly #platform: AdapterLoaderPlatform;
  readonly #cwd: string;
  readonly #home: string;
  readonly #cliEntryPath: string;
  readonly #roots: readonly string[];
  readonly #includeDefaultRoots: boolean;
  readonly #ancestorDepth: number;
  readonly #onFailure: AdapterFailureReporter;
  readonly #moduleCache = new Map<string, Promise<readonly AgentAdapter[]>>();
  readonly #adaptersById = new Map<string, AgentAdapter>();
  readonly #loadedDirs = new Set<string>();

  constructor(options: AdapterLoaderOptions) {
    this.#platform = options.platform;
    this.#cwd = options.cwd ?? options.platform.cwd();
    this.#home = options.home ?? options.platform.homedir();
    this.#cliEntryPath = options.cliEntryPath ?? options.platform.defaultEntryPath();
    this.#roots = options.roots ?? [];
    this.#includeDefaultRoots = options.includeDefaultRoots ?? true;
    this.#ancestorDepth = options.ancestorDepth ?? 5;
    this.#onFailure = options.onFailure ?? defaultReportFailure;
  }

  get adapters(): AgentAdapter[] {
    return [...this.#adaptersById.values()];
  }

  #addAdapters(adapters: readonly AgentAdapter[]): void {
    for (const adapter of adapters) {
      if (!this.#adaptersById.has(adapter.id)) this.#adaptersById.set(adapter.id, adapter);
    }
  }

  async #importResolved(specifier: string, importTarget: string): Promise<readonly AgentAdapter[]> {
    const { isAbsolute } = this.#platform.path;
    let pending = this.#moduleCache.get(importTarget);
    if (pending === undefined) {
      pending = (async (): Promise<readonly AgentAdapter[]> => {
        const mod: AdapterModuleShape = isAbsolute(importTarget)
          ? await importAdapterModule(importTarget)
          : ((await import(importTarget)) as AdapterModuleShape);
        const resolved = await resolveAdapterExports(mod);
        if (!resolved.ok) {
          if (resolved.reason === 'factory-failed') throw resolved.cause;
          throw new Error(invalidAdapterExportMessage(specifier));
        }
        if (resolved.invalid.length > 0) throw new Error(invalidAdapterExportMessage(specifier));
        return resolved.adapters;
      })();
      this.#moduleCache.set(importTarget, pending);
    }
    return pending;
  }

  /**
   * Record explicit specifiers already loaded by an injected host port so
   * discovery does not import the same adapter directory again.
   */
  async markLoadedSpecifiers(specifiers: readonly string[]): Promise<void> {
    for (const specifier of specifiers) {
      try {
        const target = await resolveSpecifierTarget(specifier, this.#cwd, this.#platform.path);
        if (target.directory !== undefined) this.#loadedDirs.add(target.directory);
      } catch {
        // The injected port owns explicit-specifier error reporting.
      }
    }
  }

  /** Load explicit specifiers, throwing on invalid/failed modules (CLI flag semantics). */
  async loadExplicit(specifiers: readonly string[]): Promise<Wrappers> {
    for (const specifier of specifiers) {
      const target = await resolveSpecifierTarget(specifier, this.#cwd, this.#platform.path);
      if (target.directory !== undefined) this.#loadedDirs.add(target.directory);
      const loaded = await this.#importResolved(specifier, target.importTarget);
      this.#addAdapters(loaded);
    }
    return { adapters: this.adapters };
  }

  async #candidateDirs(extraRoots: readonly string[] | undefined): Promise<string[]> {
    const candidateDirs: string[] = [];
    const path = this.#platform.path;
    for (const root of [...this.#roots, ...(extraRoots ?? [])]) {
      await collectConfiguredRoot(root, candidateDirs, path);
    }
    if (!this.#includeDefaultRoots) return candidateDirs;

    await collectAdapterDirs(path.join(this.#cwd, 'adapters'), '', candidateDirs, path);
    await collectAdapterDirs(path.join(this.#cwd, WORKSPACE_DIR_NAME, 'adapters'), '', candidateDirs, path);
    await collectAdapterDirs(path.join(this.#home, STATE_DIR_NAME, 'adapters'), '', candidateDirs, path);

    const resolvedEntry = await realpath(this.#cliEntryPath).catch(() => this.#cliEntryPath);
    for (const seed of [this.#cwd, path.dirname(resolvedEntry)]) {
      let dir = path.resolve(seed);
      for (let depth = 0; depth < this.#ancestorDepth; depth += 1) {
        await collectAdapterDirs(path.join(dir, 'packages'), 'adapter-', candidateDirs, path);
        await collectAdapterDirs(path.join(dir, 'node_modules', '@dirijen'), 'adapter-', candidateDirs, path);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    return candidateDirs;
  }

  async #discoverAdditional(extraRoots: readonly string[] | undefined): Promise<void> {
    const seenDirs = new Set<string>();
    for (const dir of await this.#candidateDirs(extraRoots)) {
      const canonical = await realpath(dir).catch(() => this.#platform.path.resolve(dir));
      if (seenDirs.has(canonical) || this.#loadedDirs.has(canonical)) continue;
      seenDirs.add(canonical);
      this.#loadedDirs.add(canonical);
      try {
        const target = await resolveSpecifierTarget(canonical, this.#cwd, this.#platform.path);
        const loaded = await this.#importResolved(canonical, target.importTarget);
        this.#addAdapters(loaded);
      } catch (error) {
        this.#onFailure(failureOf(canonical, error));
      }
    }
  }

  /** Discover adapters from configured/default roots (and optional explicit specifiers). */
  async discover(options: AdapterDiscoverOptions = {}): Promise<AgentAdapter[]> {
    if (options.explicitSpecifiers !== undefined && options.explicitSpecifiers.length > 0) {
      await this.loadExplicit(options.explicitSpecifiers);
    }
    await this.#discoverAdditional(options.roots);
    return this.adapters;
  }

  /** Load explicit specifiers and optionally scan discovery roots, deduped by id. */
  async load(options: AdapterLoadOptions = {}): Promise<Wrappers> {
    if (options.explicitSpecifiers !== undefined && options.explicitSpecifiers.length > 0) {
      await this.loadExplicit(options.explicitSpecifiers);
    }
    if (options.discover !== false) await this.#discoverAdditional(options.roots);
    return { adapters: this.adapters };
  }
}
