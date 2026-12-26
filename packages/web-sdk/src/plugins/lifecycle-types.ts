/**
 * Plugin lifecycle contracts, FSM transition rules, capability guards, and
 * semver apiVersion checks shared by `PluginLifecycleManager` and host tests.
 */

import type { PluginSnapshot } from '../contracts/plugins.ts';
import type { PluginServerContext } from '../server/context.ts';
import { HttpError } from '../shared/http-error.ts';
import {
  type DirijenPluginManifest,
  hasGrantedCapability,
  type PluginCapability,
  type PluginLayer,
  type PluginLifecycleState,
} from './manifest.ts';
import type { ResolvedPlugin } from './resolver.ts';
import { satisfiesSemverRange } from './semver.ts';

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
  /** Host lifecycle seam: start a fresh activation generation before `contextFor`. */
  readonly onActivationStart?: (pluginId: string) => void;
  /** Host lifecycle seam: retire the active activation generation on stop/failure. */
  readonly onDeactivation?: (pluginId: string) => void;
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
 * valid ranges including partial unions/compound clauses go through the
 * platform-neutral range helper.
 */
export function satisfiesApiVersion(range: string | undefined, version: string | undefined): boolean {
  if (!range || !version) return true;
  const trimmedRange = range.trim();
  const trimmedVersion = version.trim();
  if (!trimmedRange || trimmedRange === '*' || !trimmedVersion) return true;
  const target = /^(\d+)\.(\d+)\.(\d+)/.exec(trimmedVersion);
  if (!target) return true;
  const result = satisfiesSemverRange(
    `${target[1] ?? '0'}.${target[2] ?? '0'}.${target[3] ?? '0'}`,
    trimmedRange,
  );
  // Preserve permissive behavior for ranges the parser cannot understand.
  return result === null ? true : result;
}

/** Entry-shaped predicate input accepted by {@link isRunning}. */
export interface LifecycleStatusEntry {
  readonly status: PluginLifecycleState;
}

/** True while a plugin has a live module/hook lifecycle that must be stopped. */
export function isRunning(entry: LifecycleStatusEntry | PluginLifecycleState): boolean {
  const status = typeof entry === 'string' ? entry : entry.status;
  return status === 'active' || status === 'degraded' || status === 'initialized';
}

/** Backwards-compatible name for {@link isRunning}. */
export const isPluginRunning = isRunning;

/** Safe mode skips every plugin that is not in the trusted builtin tier. */
export function safeModeExcludes(
  plugin: { readonly layer: PluginLayer },
  safeMode: boolean | undefined,
): boolean {
  return safeMode === true && plugin.layer !== 'builtin';
}

/** Return the apiVersion exclusion message, or null when compatible. */
export function apiVersionMismatchMessage(
  plugin: { readonly manifest: Pick<DirijenPluginManifest, 'apiVersion'> },
  hostApiVersion: string | undefined,
): string | null {
  if (satisfiesApiVersion(plugin.manifest.apiVersion, hostApiVersion)) return null;
  return `apiVersion '${plugin.manifest.apiVersion}' excludes host '${hostApiVersion}'`;
}

/** Return the first missing/inactive hard requirement message, or null. */
export function missingRequirementMessage(
  pluginId: string,
  requires: readonly string[] | undefined,
  statusOf: (pluginId: string) => PluginLifecycleState | undefined,
): string | null {
  for (const reqId of requires ?? []) {
    if (statusOf(reqId) !== 'active') {
      return `plugin '${pluginId}' requires active plugin '${reqId}'`;
    }
  }
  return null;
}

/** Subject accepted by the shared activation guards. */
export type ActivationSubject = Pick<ResolvedPlugin, 'id' | 'layer' | 'manifest'>;

export interface ActivationGuardOptions {
  readonly safeMode?: boolean | undefined;
  readonly hostApiVersion?: string | undefined;
  readonly statusOf?: (pluginId: string) => PluginLifecycleState | undefined;
  /** Defaults to `true` when `statusOf` is supplied. */
  readonly checkRequires?: boolean | undefined;
}

export type ActivationExclusionReason = 'safe_mode' | 'api_version' | 'requires';

export interface ActivationExclusion {
  readonly reason: ActivationExclusionReason;
  readonly message: string;
}

/** Evaluate safe-mode, apiVersion, and requires guards without throwing. */
export function activationExclusion(
  plugin: ActivationSubject,
  options: ActivationGuardOptions,
): ActivationExclusion | null {
  if (safeModeExcludes(plugin, options.safeMode)) {
    return {
      reason: 'safe_mode',
      message: `plugin '${plugin.id}' cannot be enabled in safe mode`,
    };
  }
  const apiProblem = apiVersionMismatchMessage(plugin, options.hostApiVersion);
  if (apiProblem !== null) return { reason: 'api_version', message: apiProblem };
  const checkRequires = options.checkRequires ?? true;
  if (checkRequires && options.statusOf !== undefined) {
    const requiresProblem = missingRequirementMessage(plugin.id, plugin.manifest.requires, options.statusOf);
    if (requiresProblem !== null) return { reason: 'requires', message: requiresProblem };
  }
  return null;
}

/** Shared boot/enable/registration activation guard (safe mode, apiVersion, requires). */
export function assertActivatable(plugin: ActivationSubject, options: ActivationGuardOptions): void {
  const exclusion = activationExclusion(plugin, options);
  if (exclusion !== null) {
    throw new HttpError(409, 'INVALID_STATE', exclusion.message);
  }
}

/** Backwards-compatible name for {@link assertActivatable}. */
export const assertPluginActivatable = assertActivatable;

/** The manifest version, or `0.0.0` when neither it nor `package.json` declares one. */
export function pluginVersionOf(plugin: ResolvedPlugin): string {
  return plugin.manifest.version ?? '0.0.0';
}
