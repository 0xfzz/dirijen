/**
 * Harness module loading: contained resolution, cache-busted import, and the
 * ONE export convention every adapter package follows.
 *
 * Resolution order (identical to `@dirijen/cli`, so a harness that works in the
 * terminal works in the browser and vice versa):
 *
 *   1. `createAdapter(options?)` — the BYOH factory;
 *   2. `default` as a function — a package that only exports a factory;
 *   3. `default` as a value — an `AgentAdapter`, an `ExecAdapterSpec`, or an array.
 *
 * Everything is resolved through `realpath` and checked against the package root,
 * so a symlink cannot make the host import code from outside the harness it
 * claims to be. The `?rev=<mtime>` suffix is what makes hot-reload real: without
 * it, re-importing an edited wrapper returns the module the process already has.
 */

import { type AdapterSpec, defineExecAdapter } from '@dirijen/exec';
import type { AgentAdapter } from '@dirijen/protocol';
import { importContainedModule, resolveContainedEntry } from '../shared/module-loader.ts';
import type { DiscoveredHarness } from './discovery.ts';

export function isAdapter(value: unknown): value is AgentAdapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgentAdapter).run === 'function' &&
    typeof (value as AgentAdapter).id === 'string'
  );
}

export function isExecSpec(value: unknown): value is AdapterSpec {
  return typeof value === 'object' && value !== null && 'launch' in value && 'rules' in value;
}

function toAdapter(value: unknown): AgentAdapter | null {
  if (isAdapter(value)) return value;
  if (isExecSpec(value)) return defineExecAdapter(value);
  return null;
}

type HarnessModule = {
  createAdapter?: unknown;
  default?: unknown;
};

export interface LoadedHarness {
  readonly adapter: AgentAdapter;
  /** Absolute path the module was imported from (already containment-checked). */
  readonly entryPath: string;
}

export class HarnessLoadError extends Error {
  readonly harnessId: string;

  constructor(harnessId: string, message: string) {
    super(message);
    this.name = 'HarnessLoadError';
    this.harnessId = harnessId;
  }
}

/**
 * Import one harness and produce its `AgentAdapter`.
 *
 * `settings` is the operator's configuration (`binary`, `extraArgs`, plus any
 * harness-specific keys its `settingsSchema` declared); it is passed straight to
 * `createAdapter`, which is why that factory takes a plain object.
 */
export async function loadHarness(
  harness: DiscoveredHarness,
  settings: Record<string, unknown> = {},
): Promise<LoadedHarness> {
  const entryPath = resolveContainedEntry(harness.root, harness.entryPath);
  if (entryPath === null) {
    throw new HarnessLoadError(harness.id, `'${harness.id}' entry is missing or escapes its package root`);
  }

  let mod: HarnessModule;
  try {
    mod = await importContainedModule<HarnessModule>(entryPath);
  } catch (error) {
    throw new HarnessLoadError(harness.id, error instanceof Error ? error.message : String(error));
  }

  const fromFactory =
    typeof mod.createAdapter === 'function'
      ? await (mod.createAdapter as (opts: unknown) => unknown)(settings)
      : undefined;
  const adapter = toAdapter(fromFactory);
  if (adapter !== null) return { adapter, entryPath };

  const fallback =
    typeof mod.default === 'function'
      ? await (mod.default as (opts: unknown) => unknown)(settings)
      : mod.default;
  const exported = Array.isArray(fallback) ? fallback : [fallback];
  const adapters = exported
    .map(toAdapter)
    .filter((candidate): candidate is AgentAdapter => candidate !== null);

  if (adapters.length === 0) {
    throw new HarnessLoadError(
      harness.id,
      `'${harness.id}' exports no adapter: expected createAdapter(), or a default adapter / exec spec`,
    );
  }
  if (adapters.length > 1) {
    const match = adapters.find((candidate) => candidate.id === harness.id);
    if (match !== undefined) return { adapter: match, entryPath };
    throw new HarnessLoadError(
      harness.id,
      `'${harness.id}' exports ${adapters.length} adapters (${adapters.map((a) => a.id).join(', ')}); none matches the manifest id`,
    );
  }
  return { adapter: adapters[0] as AgentAdapter, entryPath };
}
