/**
 * Plugin lifecycle contracts, FSM transition rules, capability guards, and
 * semver apiVersion checks shared by `PluginLifecycleManager` and host tests.
 */

import type { PluginSnapshot } from '../contracts/plugins.ts';
import type { PluginServerContext } from '../server/context.ts';
import { HttpError } from '../shared/http-error.ts';
import { hasGrantedCapability, type PluginCapability, type PluginLifecycleState } from './manifest.ts';
import type { ResolvedPlugin } from './resolver.ts';

export type { PluginSnapshot };

/** A plugin's server-side module; all hooks are optional. */
export interface PluginServerModule {
  onLoad?(ctx: PluginServerContext): void | Promise<void>;
  onStart?(ctx: PluginServerContext): void | Promise<void>;
  onStop?(ctx: PluginServerContext): void | Promise<void>;
  onSettingsChange?(settings: unknown, ctx: PluginServerContext): void | Promise<void>;
}

/** Persisted per-plugin state. The kernel stores this in the `plugins` table. */
export interface PluginStateRecord {
  readonly id: string;
  readonly sourceType: string;
  readonly sourcePath: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly loadOrder: number;
  readonly priorityOverride: number | null;
  readonly grantedCaps: readonly PluginCapability[];
  readonly status: PluginLifecycleState;
  readonly lastError: string | null;
  readonly updatedAt: number;
}

export interface PluginLifecycleStore {
  load(pluginId: string): PluginStateRecord | undefined;
  save(record: PluginStateRecord): void;
  remove(pluginId: string): void;
}

/** Loads a plugin's server module by id (a dynamic `import` of its entry path). */
export type PluginServerModuleLoader = (plugin: ResolvedPlugin) => Promise<PluginServerModule | null>;

export interface LifecycleManagerOptions {
  /** Fallback context when `contextFor` is not supplied. */
  readonly context?: PluginServerContext;
  /**
   * Per-plugin context view. Lets the kernel hand each plugin its own
   * `scopedDb`; required in practice (the kernel always supplies it).
   */
  readonly contextFor?: (pluginId: string) => PluginServerContext;
  readonly store: PluginLifecycleStore;
  readonly loadServerModule?: PluginServerModuleLoader;
  /** The host apiVersion; a manifest whose range excludes it is quarantined. */
  readonly hostApiVersion?: string;
  /** `--safe-mode`: skip every `layer !== 'builtin'` plugin (PRD §8.3). */
  readonly safeMode?: boolean;
  readonly log?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    data?: Record<string, unknown>,
  ) => void;
  readonly onSettingsUpdated?: (pluginId: string, settings: unknown) => void;
}

const ALLOWED_TRANSITIONS: Readonly<Record<PluginLifecycleState, readonly PluginLifecycleState[]>> = {
  discovered: ['validated', 'error'],
  validated: ['resolved', 'disabled', 'error'],
  resolved: ['initialized', 'disabled', 'error'],
  initialized: ['starting', 'stopping', 'error'],
  starting: ['active', 'error'],
  active: ['degraded', 'stopping', 'error'],
  degraded: ['stopping', 'active', 'error'],
  stopping: ['disabled', 'error'],
  disabled: ['resolved', 'unloaded'],
  unloaded: [],
  error: ['disabled', 'resolved'],
};

export function canTransition(from: PluginLifecycleState, to: PluginLifecycleState): boolean {
  return from === to || (ALLOWED_TRANSITIONS[from]?.includes(to) ?? false);
}

export function assertTransition(from: PluginLifecycleState, to: PluginLifecycleState, id: string): void {
  if (!canTransition(from, to)) {
    throw new HttpError(409, 'INVALID_STATE', `plugin '${id}' cannot move ${from} -> ${to}`);
  }
}

export function assertPluginCapability(
  pluginId: string,
  granted: readonly PluginCapability[],
  required: PluginCapability,
  action: string,
): void {
  if (!hasGrantedCapability(granted, required)) {
    throw new HttpError(
      403,
      'CAPABILITY_DENIED',
      `plugin '${pluginId}' lacks capability '${required}' required to ${action}`,
    );
  }
}

/** Evaluate the small semver-range subset manifests actually use (`^`, `~`, `>=`, exact, `*`). */
export function satisfiesApiVersion(range: string | undefined, version: string | undefined): boolean {
  if (!range || range === '*' || !version) return true;
  const parseTuple = (raw: string): [number, number, number] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const target = parseTuple(version);
  if (!target) return true;
  const trimmed = range.trim();
  const validRange = /^(?:\^|~|>=)?\d+\.\d+\.\d+/.test(trimmed);
  if (!validRange) return true;

  // Use Bun's native semver matcher when available; keep pure-JS fallback for Node 22.
  const bunSemver = (globalThis as { Bun?: { semver?: { satisfies?: (v: string, r: string) => boolean } } })
    .Bun?.semver;
  if (typeof bunSemver?.satisfies === 'function') {
    const baseVersion = `${target[0]}.${target[1]}.${target[2]}`;
    const rangeMatch = /^(?:\^|~|>=)?\d+\.\d+\.\d+/.exec(trimmed);
    if (rangeMatch) return bunSemver.satisfies(baseVersion, rangeMatch[0]);
  }

  const compare = (a: [number, number, number], b: [number, number, number]): number =>
    a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

  const caret = /^\^(\d+)\.(\d+)\.(\d+)/.exec(trimmed);
  if (caret) {
    const base: [number, number, number] = [Number(caret[1]), Number(caret[2]), Number(caret[3])];
    if (compare(target, base) < 0) return false;
    if (base[0] > 0) return target[0] === base[0];
    if (base[1] > 0) return target[0] === 0 && target[1] === base[1];
    return target[0] === 0 && target[1] === 0 && target[2] === base[2];
  }

  const tilde = /^~(\d+)\.(\d+)\.(\d+)/.exec(trimmed);
  if (tilde) {
    const base: [number, number, number] = [Number(tilde[1]), Number(tilde[2]), Number(tilde[3])];
    return compare(target, base) >= 0 && target[0] === base[0] && target[1] === base[1];
  }

  const gte = /^>=(\d+)\.(\d+)\.(\d+)/.exec(trimmed);
  if (gte) return compare(target, [Number(gte[1]), Number(gte[2]), Number(gte[3])]) >= 0;

  const exact = parseTuple(trimmed);
  if (exact) return compare(target, exact) === 0;
  return true;
}

/** The manifest version, or `0.0.0` when neither it nor `package.json` declares one. */
export function pluginVersionOf(plugin: ResolvedPlugin): string {
  return plugin.manifest.version ?? '0.0.0';
}
