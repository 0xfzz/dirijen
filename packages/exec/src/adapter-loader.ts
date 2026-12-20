/**
 * Shared adapter-module loading policy.
 *
 * Both hosts (`@dirijen/cli` and `@dirijen/web`) load adapter packages through
 * this module so the export convention has one definition:
 *
 *   1. `createAdapter(options?)` — the BYOH factory every adapter package exports;
 *   2. `default` as a function — a package that only exports a factory;
 *   3. `default` as a value — an `AgentAdapter`, an exec spec, or an array of them.
 *
 * If `createAdapter` runs but yields no usable adapter, resolution falls back to
 * the default export, matching the historical host behavior.
 *
 * Exec specs are compiled into adapters here so hosts only vary in how they
 * resolve a specifier and how they report failures.
 */
import { importContainedModule } from '@dirijen/platform';
import type { AgentAdapter } from '@dirijen/protocol';
import { defineExecAdapter } from './adapters/exec.ts';
import type { ExecAdapterSpec } from './spec.ts';

export interface AdapterModuleShape {
  createAdapter?: unknown;
  default?: unknown;
}

export function isAdapter(value: unknown): value is AgentAdapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AgentAdapter).id === 'string' &&
    (value as AgentAdapter).id.trim() !== '' &&
    typeof (value as AgentAdapter).run === 'function'
  );
}

export function isExecSpec(value: unknown): value is ExecAdapterSpec {
  return typeof value === 'object' && value !== null && 'launch' in value && 'rules' in value;
}

/** Compile one exported value into an adapter; `null` when the value is unrecognised. */
export function toAdapter(value: unknown): AgentAdapter | null {
  if (isAdapter(value)) return value;
  if (isExecSpec(value)) return defineExecAdapter(value);
  return null;
}

export type AdapterExportsResolution =
  | {
      readonly ok: true;
      readonly adapters: readonly AgentAdapter[];
      /** Exported values that did not satisfy the adapter or exec-spec shape. */
      readonly invalid: readonly unknown[];
    }
  | {
      readonly ok: false;
      readonly reason: 'factory-failed';
      readonly cause: unknown;
    }
  | {
      readonly ok: false;
      readonly reason: 'no-adapters';
      readonly exported: readonly unknown[];
    };

export interface ResolveAdapterExportsOptions {
  /** Passed to `createAdapter` / default factories; omitted calls them with no arguments. */
  readonly settings?: Record<string, unknown>;
}

/** Import an adapter module with containment + cache busting. */
export function importAdapterModule(entryPath: string): Promise<AdapterModuleShape> {
  return importContainedModule<AdapterModuleShape>(entryPath);
}

/**
 * Apply the export convention to an already-imported module.
 *
 * Factory failures are returned rather than thrown so callers can wrap them in
 * their own error taxonomy (a plain `Error` in the CLI, a tagged Effect failure
 * in `@dirijen/web`).
 */
export async function resolveAdapterExports(
  mod: AdapterModuleShape,
  options: ResolveAdapterExportsOptions = {},
): Promise<AdapterExportsResolution> {
  const invoke = (factory: unknown): unknown =>
    options.settings === undefined
      ? (factory as () => unknown)()
      : (factory as (settings: Record<string, unknown>) => unknown)(options.settings);

  const toList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
  const convert = (values: readonly unknown[]): { adapters: AgentAdapter[]; invalid: unknown[] } => {
    const adapters: AgentAdapter[] = [];
    const invalid: unknown[] = [];
    for (const item of values) {
      const adapter = toAdapter(item);
      if (adapter === null) invalid.push(item);
      else adapters.push(adapter);
    }
    return { adapters, invalid };
  };

  let factoryValues: unknown[] = [];
  if (typeof mod.createAdapter === 'function') {
    try {
      factoryValues = toList(await invoke(mod.createAdapter));
    } catch (cause) {
      return { ok: false, reason: 'factory-failed', cause };
    }
  }
  // Conversion stays outside the factory try/catch so a getter/proxy defect
  // propagates as a defect rather than being persisted as a load failure.
  let converted = convert(factoryValues);
  let exported = [...factoryValues];
  if (converted.adapters.length === 0) {
    let fallbackValue: unknown;
    if (typeof mod.default === 'function') {
      try {
        fallbackValue = await invoke(mod.default);
      } catch (cause) {
        return { ok: false, reason: 'factory-failed', cause };
      }
    } else {
      fallbackValue = mod.default;
    }
    const fallbackValues = toList(fallbackValue);
    exported = [...exported, ...fallbackValues];
    converted = convert(fallbackValues);
  }

  if (converted.adapters.length === 0) return { ok: false, reason: 'no-adapters', exported };
  return { ok: true, adapters: converted.adapters, invalid: converted.invalid };
}

/** The one user-facing error message for a module that exports nothing usable. */
export function invalidAdapterExportMessage(label: string): string {
  return `${label}: export createAdapter(), or a default adapter / exec spec (or an array of them)`;
}
