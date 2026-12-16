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
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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
