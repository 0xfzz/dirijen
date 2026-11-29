/**
 * Loading wrappers for the CLI.
 *
 * Core ships no harness, so a terminal user names the wrappers to load: a
 * package name (`@dirijen/adapter-example`) or a path. Each module's default
 * export is an adapter, an exec spec, or an array of them; nothing else is
 * guessed at.
 */
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentAdapter } from '../contract/adapter.ts';
import type { ExecAdapterSpec } from '../contract/adapter-spec.ts';
import type { DirijenOptions } from '../contract/api.ts';

export type Wrappers = Required<Pick<DirijenOptions, 'adapters' | 'adapterSpecs'>>;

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
  const wrappers: Wrappers = { adapters: [], adapterSpecs: [] };
  for (const specifier of specifiers) {
    const mod = (await import(toImportable(specifier, cwd))) as { default?: unknown };
    const exported = Array.isArray(mod.default) ? mod.default : [mod.default];
    for (const item of exported) {
      if (isAdapter(item)) wrappers.adapters.push(item);
      else if (isExecSpec(item)) wrappers.adapterSpecs.push(item);
      else {
        throw new Error(
          `${specifier}: the default export must be an adapter, an exec spec, or an array of them`,
        );
      }
    }
  }
  return wrappers;
}
