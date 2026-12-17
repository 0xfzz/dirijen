/**
 * Loading wrappers for the CLI.
 *
 * Core ships no harness, so a terminal user names the wrappers to load: a
 * package name (`@dirijen/adapter-example`) or a path. Both ceremony levels are
 * supported, in the same order `@dirijen/web` uses:
 *
 *   1. `createAdapter(options?)` — the BYOH factory every adapter package exports;
 *   2. `default` as a function — a package that only exports a factory;
 *   3. `default` as a value — an `AgentAdapter`, an exec spec, or an array of them.
 *
 * Exec specs are compiled into adapters using `@dirijen/exec`.
 */
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineExecAdapter, type ExecAdapterSpec } from '@dirijen/exec';
import type { AgentAdapter } from '@dirijen/protocol';

export interface Wrappers {
  adapters: AgentAdapter[];
}

/** `--adapter` values first, then `DIRIJEN_ADAPTERS` (comma-separated). */
export function wrapperSpecifiers(flags: readonly string[], env: string | undefined): string[] {
  const fromEnv = (env ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...flags, ...fromEnv];
}

const isAdapter = (value: unknown): value is AgentAdapter =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as AgentAdapter).id === 'string' &&
  (value as AgentAdapter).id.trim() !== '' &&
  typeof (value as AgentAdapter).run === 'function';

const isExecSpec = (value: unknown): value is ExecAdapterSpec =>
  typeof value === 'object' && value !== null && 'launch' in value && 'rules' in value;

const isInsideDir = (root: string, candidate: string): boolean => {
  const rel = relative(root, candidate);
  return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
};

async function readJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function pickPackageEntry(pkg: Record<string, unknown>): string | undefined {
  const exportsField = pkg['exports'];
  if (typeof exportsField === 'string') return exportsField;
  if (typeof exportsField === 'object' && exportsField !== null && !Array.isArray(exportsField)) {
    const root = (exportsField as Record<string, unknown>)['.'] ?? exportsField;
    if (typeof root === 'string') return root;
    if (typeof root === 'object' && root !== null && !Array.isArray(root)) {
      const record = root as Record<string, unknown>;
      for (const key of ['bun', 'import', 'default']) {
        if (typeof record[key] === 'string') return record[key] as string;
      }
    }
  }
  return typeof pkg['main'] === 'string' ? pkg['main'] : undefined;
}

/** Resolve a path against `cwd` (expanding directories via manifest/package entry); leave package names to Node. */
async function toImportable(specifier: string, cwd: string): Promise<string> {
  if (!specifier.startsWith('.') && !isAbsolute(specifier)) return specifier;

  const target = resolve(cwd, specifier);
  const info = await stat(target).catch(() => null);
  if (!info?.isDirectory()) return pathToFileURL(target).href;

  const manifest = await readJsonFile(join(target, 'dirijen.adapter.json'));
  const pkg = manifest ? null : await readJsonFile(join(target, 'package.json'));
  const relEntry =
    manifest && typeof manifest['entry'] === 'string'
      ? manifest['entry']
      : pkg
        ? pickPackageEntry(pkg)
        : undefined;

  if (relEntry) {
    const resolvedEntry = resolve(target, relEntry);
    if (!isInsideDir(target, resolvedEntry)) {
      throw new Error(`${specifier}: entry path '${relEntry}' escapes the adapter directory`);
    }
    return pathToFileURL(resolvedEntry).href;
  }

  for (const fallback of ['index.ts', 'index.mjs', 'index.js']) {
    const candidate = join(target, fallback);
    if (
      await stat(candidate).then(
        (s) => s.isFile(),
        () => false,
      )
    ) {
      return pathToFileURL(candidate).href;
    }
  }

  throw new Error(`${specifier}: directory has no dirijen.adapter.json, package.json entry, or index file`);
}

type ModuleShape = {
  createAdapter?: unknown;
  default?: unknown;
};

/** Apply the resolution order above and validate every contributed adapter or spec. */
async function resolveExports(specifier: string, mod: ModuleShape): Promise<unknown[]> {
  const exported =
    typeof mod.createAdapter === 'function'
      ? [await mod.createAdapter()]
      : typeof mod.default === 'function'
        ? [await (mod.default as () => unknown)()]
        : Array.isArray(mod.default)
          ? mod.default
          : [mod.default];

  for (const item of exported) {
    if (!isAdapter(item) && !isExecSpec(item)) {
      throw new Error(
        `${specifier}: export createAdapter(), or a default adapter / exec spec (or an array of them)`,
      );
    }
  }
  return exported;
}

export async function loadWrappers(specifiers: readonly string[], cwd = process.cwd()): Promise<Wrappers> {
  const wrappers: Wrappers = { adapters: [] };
  for (const specifier of specifiers) {
    const importTarget = await toImportable(specifier, cwd);
    const mod = (await import(importTarget)) as ModuleShape;
    for (const item of await resolveExports(specifier, mod)) {
      if (isAdapter(item)) wrappers.adapters.push(item);
      else if (isExecSpec(item)) wrappers.adapters.push(defineExecAdapter(item));
      else throw new Error(`${specifier}: unexpected wrapper entry`);
    }
  }
  return wrappers;
}

async function isNonExampleAdapterDir(dir: string): Promise<boolean> {
  const pkg = await readJsonFile(join(dir, 'package.json'));
  if (pkg?.['dirijenExample'] === true) return false;
  const manifest = await readJsonFile(join(dir, 'dirijen.adapter.json'));
  if (manifest && typeof manifest['entry'] === 'string') return true;
  if (pkg && pickPackageEntry(pkg) !== undefined) return true;
  for (const fallback of ['index.ts', 'index.mjs', 'index.js']) {
    const isFile = await stat(join(dir, fallback)).then(
      (s) => s.isFile(),
      () => false,
    );
    if (isFile) return true;
  }
  return false;
}

async function collectAdapterDirs(parentDir: string, prefix: string, out: string[]): Promise<void> {
  const entries = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (prefix !== '' && !entry.name.startsWith(prefix)) continue;
    const candidate = join(parentDir, entry.name);
    if (await isNonExampleAdapterDir(candidate)) out.push(candidate);
  }
}

/**
 * Discover installed adapters (explicit `--adapter` / `DIRIJEN_ADAPTERS`,
 * workspace/user adapter dirs, and shipped `adapter-*` packages) for
 * read-only commands (`read`, `recall`) so native transcripts from other
 * harnesses remain readable regardless of current working directory.
 */
export async function loadReadOnlyAdapters(
  opts: { explicitSpecifiers?: readonly string[]; cwd?: string; home?: string; cliEntryPath?: string } = {},
): Promise<AgentAdapter[]> {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.home ?? homedir();
  const adaptersById = new Map<string, AgentAdapter>();
  const addAdapters = (list: readonly AgentAdapter[]): void => {
    for (const adapter of list) {
      if (!adaptersById.has(adapter.id)) adaptersById.set(adapter.id, adapter);
    }
  };

  if (opts.explicitSpecifiers && opts.explicitSpecifiers.length > 0) {
    const explicit = await loadWrappers(opts.explicitSpecifiers, cwd);
    addAdapters(explicit.adapters);
  }

  const candidateDirs: string[] = [];
  await collectAdapterDirs(join(cwd, 'adapters'), '', candidateDirs);
  await collectAdapterDirs(join(cwd, '.dirijen', 'adapters'), '', candidateDirs);
  await collectAdapterDirs(join(home, '.dirijen', 'adapters'), '', candidateDirs);

  const entryPath = opts.cliEntryPath ?? fileURLToPath(import.meta.url);
  const resolvedEntry = await realpath(entryPath).catch(() => entryPath);
  for (const seed of [cwd, dirname(resolvedEntry)]) {
    let dir = resolve(seed);
    for (let depth = 0; depth < 5; depth += 1) {
      await collectAdapterDirs(join(dir, 'packages'), 'adapter-', candidateDirs);
      await collectAdapterDirs(join(dir, 'node_modules', '@dirijen'), 'adapter-', candidateDirs);
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  const seenDirs = new Set<string>();
  for (const dir of candidateDirs) {
    const canonical = await realpath(dir).catch(() => resolve(dir));
    if (seenDirs.has(canonical)) continue;
    seenDirs.add(canonical);
    try {
      const loaded = await loadWrappers([canonical], cwd);
      addAdapters(loaded.adapters);
    } catch {
      // Skip broken or incompatible optional adapter directories in read-only mode.
    }
  }

  return [...adaptersById.values()];
}
