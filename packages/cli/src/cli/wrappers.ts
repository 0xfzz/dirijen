/**
 * Loading wrappers for the CLI.
 *
 * Core ships no harness, so a terminal user names the wrappers to load: a
 * package name (`@dirijen/adapter-example`) or a path. Each module's default
 * export is an adapter, an exec spec, or an array of them; exec specs are
 * compiled into adapters using `@dirijen/exec`.
 */
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentAdapter } from '@dirijen/core';
import { defineExecAdapter, type ExecAdapterSpec } from '@dirijen/exec';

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
  typeof value === 'object' && value !== null && typeof (value as AgentAdapter).run === 'function';

const isExecSpec = (value: unknown): value is ExecAdapterSpec =>
  typeof value === 'object' && value !== null && 'launch' in value && 'rules' in value;

/** Resolve a path against the working directory; leave a package name to Node. */
const toImportable = (specifier: string, cwd: string): string =>
  specifier.startsWith('.') || isAbsolute(specifier)
    ? pathToFileURL(resolve(cwd, specifier)).href
    : specifier;

export async function loadWrappers(specifiers: readonly string[], cwd = process.cwd()): Promise<Wrappers> {
  const wrappers: Wrappers = { adapters: [] };
  for (const specifier of specifiers) {
    const mod = (await import(toImportable(specifier, cwd))) as { default?: unknown };
    const exported = Array.isArray(mod.default) ? mod.default : [mod.default];
    for (const item of exported) {
      if (isAdapter(item)) wrappers.adapters.push(item);
      else if (isExecSpec(item)) wrappers.adapters.push(defineExecAdapter(item));
      else {
        throw new Error(
          `${specifier}: the default export must be an adapter, an exec spec, or an array of them`,
        );
      }
    }
  }
  return wrappers;
}
