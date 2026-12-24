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

/**
 * Evaluate a manifest's semver range against the host version. Missing/invalid
 * versions and unparseable ranges stay permissive for manifest compatibility;
 * valid ranges including partial unions/compound clauses are delegated to
 * `Bun.semver`.
 */
export function satisfiesApiVersion(range: string | undefined, version: string | undefined): boolean {
  if (!range || !version) return true;
  const trimmedRange = range.trim();
  const trimmedVersion = version.trim();
  if (!trimmedRange || trimmedRange === '*' || !trimmedVersion) return true;
  const target = /^(\d+)\.(\d+)\.(\d+)/.exec(trimmedVersion);
  if (!target) return true;
  try {
    return Bun.semver.satisfies(`${target[1]}.${target[2]}.${target[3]}`, trimmedRange);
  } catch {
    // Preserve the permissive behavior for ranges Bun cannot parse.
    return true;
  }
}

/** The manifest version, or `0.0.0` when neither it nor `package.json` declares one. */
export function pluginVersionOf(plugin: ResolvedPlugin): string {
  return plugin.manifest.version ?? '0.0.0';
}
