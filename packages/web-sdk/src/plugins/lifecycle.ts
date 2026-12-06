/**
 * Plugin lifecycle Finite State Machine + `PluginLifecycleManager` (PRD §7.1).
 *
 * The FSM is enforced, not advisory: every status change goes through
 * `transition()`, an illegal edge throws `409 INVALID_STATE`, and the resulting
 * `status` / `last_error` / `enabled` / `load_order` are persisted through the
 * injected `PluginLifecycleStore` so a restart resumes the same picture.
 *
 * The manager drives the boot sequence in the resolver's order — `onLoad`
 * (migrations + settings) then `onStart` (routes/hooks) — and quarantines a
 * plugin whose hook throws without taking the server down: only that plugin is
 * marked `error`, the rest keep booting.
 */

import type { PluginServerContext } from '../server/context.ts';
import { HttpError } from '../shared/http-error.ts';
import { validatePluginSettings } from '../shared/plugin-settings.ts';
import type { DirijenPluginManifest, PluginCapability, PluginLifecycleState } from './manifest.ts';
import type { ResolvedPlugin } from './resolver.ts';
import { grantedCapabilities } from './trust.ts';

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

export interface PluginSnapshot {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly sourceType: string;
  readonly sourcePath: string;
  readonly layer: string;
  readonly priority: number;
  readonly loadOrder: number;
  readonly enabled: boolean;
  readonly status: PluginLifecycleState;
  readonly lastError: string | null;
  readonly capabilities: readonly PluginCapability[];
  readonly requires: readonly string[];
  readonly after: readonly string[];
  readonly before: readonly string[];
  readonly settingsSchema: DirijenPluginManifest['settingsSchema'];
  readonly settings: unknown;
  readonly clientUrl?: string;
  readonly stylesUrl?: string;
  readonly grantedCaps: readonly PluginCapability[];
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

function assertTransition(from: PluginLifecycleState, to: PluginLifecycleState, id: string): void {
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
  if (!granted.includes(required)) {
    throw new HttpError(
      403,
      'CAPABILITY_DENIED',
      `plugin '${pluginId}' lacks capability '${required}' required to ${action}`,
    );
  }
}

interface Entry {
  readonly resolved: ResolvedPlugin;
  status: PluginLifecycleState;
  booted: boolean;
  enabled: boolean;
  loadOrder: number;
  priorityOverride: number | null;
  grantedCaps: readonly PluginCapability[];
  lastError: string | null;
  module: PluginServerModule | null;
  /** Undo handles returned by `onStart` (route/hook deregistration). */
  disposers: Array<() => void>;
}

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

/** Evaluate the small semver-range subset manifests actually use (`^`, `~`, `>=`, exact, `*`). */
function satisfiesApiVersion(range: string | undefined, version: string | undefined): boolean {
  if (!range || range === '*' || !version) return true;
  const parseTuple = (raw: string): [number, number, number] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const compare = (a: [number, number, number], b: [number, number, number]): number =>
    a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

  const target = parseTuple(version);
  if (!target) return true;
  const trimmed = range.trim();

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
function pluginVersionOf(plugin: ResolvedPlugin): string {
  return plugin.manifest.version ?? '0.0.0';
}

export class PluginLifecycleManager {
  private readonly entries = new Map<string, Entry>();
  private readonly contextFor: (pluginId: string) => PluginServerContext;
  private readonly store: PluginLifecycleStore;
  private readonly loadServerModule: PluginServerModuleLoader;
  private readonly hostApiVersion: string | undefined;
  private readonly safeMode: boolean;
  private readonly log: LifecycleManagerOptions['log'];
  private readonly onSettingsUpdated: LifecycleManagerOptions['onSettingsUpdated'];

  constructor(resolvedPlugins: readonly ResolvedPlugin[], options: LifecycleManagerOptions) {
    this.contextFor =
      options.contextFor ??
      (() => {
        if (!options.context) throw new HttpError(500, 'INTERNAL', 'lifecycle manager has no plugin context');
        return options.context;
      });
    this.store = options.store;
    this.hostApiVersion = options.hostApiVersion;
    this.safeMode = options.safeMode ?? false;
    this.log = options.log;
    this.onSettingsUpdated = options.onSettingsUpdated;
    this.loadServerModule = options.loadServerModule ?? (async () => null);

    let fallbackOrder = 0;
    for (const plugin of resolvedPlugins) {
      const persisted = this.store.load(plugin.id);
      this.entries.set(plugin.id, {
        resolved: plugin,
        // Seed status from SQLite so a fresh process lists the persisted picture
        // before it boots; `boot()` then re-validates and (re)activates.
        status: plugin.status === 'error' ? 'error' : (persisted?.status ?? 'discovered'),
        booted: false,
        enabled: persisted?.enabled !== false,
        loadOrder: persisted?.loadOrder ?? fallbackOrder,
        priorityOverride: persisted?.priorityOverride ?? null,
        grantedCaps: grantedCapabilities(plugin, persisted?.grantedCaps),
        lastError: plugin.status === 'error' ? (plugin.error ?? 'quarantined during resolution') : null,
        module: null,
        disposers: [],
      });
      fallbackOrder += 1;
    }
  }

  /** Snapshot of every known plugin, ordered by load order then id. */
  list(): PluginSnapshot[] {
    return [...this.entries.values()]
      .sort((a, b) => a.loadOrder - b.loadOrder || (a.resolved.id < b.resolved.id ? -1 : 1))
      .map((entry) => this.snapshot(entry));
  }

  get(pluginId: string): PluginSnapshot {
    return this.snapshot(this.require(pluginId));
  }

  /** Only `active` plugins boot in the browser, in load order. */
  activeClientPlugins(): PluginSnapshot[] {
    return this.list().filter((snapshot) => snapshot.status === 'active' && snapshot.clientUrl !== undefined);
  }

  settings(pluginId: string): { ok: true; value: unknown } | { ok: false; problems: readonly string[] } {
    const entry = this.require(pluginId);
    const stored = this.contextFor(pluginId).scopedDb.settings();
    const validated = validatePluginSettings(entry.resolved.manifest.settingsSchema, stored ?? {});
    return validated.ok ? { ok: true, value: validated.value } : validated;
  }

  updateSettings(pluginId: string, raw: unknown): void {
    const entry = this.require(pluginId);
    const validated = validatePluginSettings(entry.resolved.manifest.settingsSchema, raw);
    if (!validated.ok) {
      throw new HttpError(400, 'INVALID_BODY', validated.problems.join('; '));
    }
    const context = this.contextFor(pluginId);
    context.scopedDb.saveSettings(validated.value);
    const onSettingsChange = entry.module?.onSettingsChange;
    if (onSettingsChange) {
      // A throwing/rejecting third-party callback must not become an unhandled
      // rejection, which terminates a default-mode Node process.
      void Promise.resolve()
        .then(() => onSettingsChange(validated.value, context))
        .catch((error) => {
          this.log?.('error', `plugin '${pluginId}' onSettingsChange threw`, {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
    this.onSettingsUpdated?.(pluginId, validated.value);
  }

  private setStatus(entry: Entry, to: PluginLifecycleState, lastError: string | null = null): void {
    assertTransition(entry.status, to, entry.resolved.id);
    entry.status = to;
    entry.lastError = to === 'error' ? (lastError ?? entry.lastError) : null;
    this.persist(entry);
  }

  /**
   * Boot every enabled plugin in load order. Resolution failures (cycle/missing
   * dep) never abort the loop; a plugin whose `onLoad`/`onStart` throws becomes
   * `error` and the remaining plugins still boot.
   */
  async boot(): Promise<PluginSnapshot[]> {
    const ordered = [...this.entries.values()].sort(
      (a, b) => a.loadOrder - b.loadOrder || (a.resolved.id < b.resolved.id ? -1 : 1),
    );

    for (const entry of ordered) {
      if (!entry.booted) {
        entry.status = 'discovered';
        entry.booted = true;
      }
      // Safe mode bypasses every non-builtin plugin before anything else, so a
      // buggy user/override plugin can never lock the operator out (PRD §8.3).
      if (entry.resolved.status === 'error') {
        this.setStatus(entry, 'error', entry.resolved.error ?? 'quarantined during resolution');
        this.log?.('warn', `plugin '${entry.resolved.id}' quarantined`, { error: entry.lastError });
        continue;
      }
      this.setStatus(entry, 'validated');
      if (this.safeMode && entry.resolved.layer !== 'builtin') {
        this.setStatus(entry, 'disabled');
        this.log?.('info', `plugin '${entry.resolved.id}' skipped (safe mode)`);
        continue;
      }
      if (!satisfiesApiVersion(entry.resolved.manifest.apiVersion, this.hostApiVersion)) {
        const message = `apiVersion '${entry.resolved.manifest.apiVersion}' excludes host '${this.hostApiVersion}'`;
        this.setStatus(entry, 'error', message);
        this.log?.('warn', `plugin '${entry.resolved.id}' failed apiVersion check`, {
          error: entry.lastError,
        });
        continue;
      }

      if (!entry.enabled) {
        this.setStatus(entry, 'disabled');
        continue;
      }

      await this.activate(entry);
    }
    return this.list();
  }

  private async activate(entry: Entry): Promise<void> {
    const id = entry.resolved.id;
    try {
      this.setStatus(entry, 'resolved');

      const module = await this.loadServerModule(entry.resolved);
      entry.module = module;
      const context = this.contextFor(id);

      if (module?.onLoad) await module.onLoad(context);
      this.setStatus(entry, 'initialized');
      this.setStatus(entry, 'starting');

      if (module?.onStart) await module.onStart(context);
      this.setStatus(entry, 'active');
      this.log?.('info', `plugin '${id}' active`, { loadOrder: entry.loadOrder });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const dispose of entry.disposers.splice(0, entry.disposers.length)) {
        try {
          dispose();
        } catch {
          // Best-effort cleanup of partial registrations from failed boot.
        }
      }
      entry.module = null;
      this.setStatus(entry, 'error', message);
      this.log?.('error', `plugin '${id}' failed to start`, { error: message });
    }
  }

  /** Stop a plugin: `onStop` for the disposers, then `disabled`. */
  async disable(pluginId: string): Promise<PluginSnapshot> {
    const entry = this.require(pluginId);
    entry.enabled = false;
    if (entry.status === 'active' || entry.status === 'degraded' || entry.status === 'initialized') {
      await this.stop(entry);
    } else if (entry.status !== 'disabled') {
      this.setStatus(entry, 'disabled');
    } else {
      this.persist(entry);
    }
    return this.snapshot(entry);
  }

  /** Re-enable a disabled/errored plugin with full safeMode, apiVersion, and requires validation. */
  async enable(pluginId: string): Promise<PluginSnapshot> {
    const entry = this.require(pluginId);
    if (this.safeMode && entry.resolved.layer !== 'builtin') {
      throw new HttpError(409, 'INVALID_STATE', `plugin '${pluginId}' cannot be enabled in safe mode`);
    }
    if (!satisfiesApiVersion(entry.resolved.manifest.apiVersion, this.hostApiVersion)) {
      const message = `apiVersion '${entry.resolved.manifest.apiVersion}' excludes host '${this.hostApiVersion}'`;
      this.setStatus(entry, 'error', message);
      throw new HttpError(409, 'INVALID_STATE', message);
    }
    for (const reqId of entry.resolved.manifest.requires ?? []) {
      const dep = this.entries.get(reqId);
      if (dep?.status !== 'active') {
        const message = `plugin '${pluginId}' requires active plugin '${reqId}'`;
        throw new HttpError(409, 'INVALID_STATE', message);
      }
    }
    entry.enabled = true;
    if (entry.status === 'disabled' || entry.status === 'error' || entry.status === 'validated') {
      await this.activate(entry);
    }
    return this.snapshot(entry);
  }

  /** Dynamically register an installed plugin into the live manager. */
  async registerPlugin(resolved: ResolvedPlugin, opts?: { enable?: boolean }): Promise<PluginSnapshot> {
    const existing = this.entries.get(resolved.id);
    if (existing) {
      if (
        existing.status === 'active' ||
        existing.status === 'degraded' ||
        existing.status === 'initialized'
      ) {
        await this.stop(existing);
      }
      this.entries.delete(resolved.id);
    }
    const maxOrder = [...this.entries.values()].reduce((max, item) => Math.max(max, item.loadOrder), -1);
    const shouldEnable = opts?.enable ?? true;
    const entry: Entry = {
      resolved,
      status: 'discovered',
      booted: true,
      enabled: shouldEnable,
      loadOrder: maxOrder + 1,
      priorityOverride: null,
      grantedCaps: grantedCapabilities(resolved),
      lastError: null,
      module: null,
      disposers: [],
    };
    this.entries.set(resolved.id, entry);
    this.setStatus(entry, 'validated');
    if (this.safeMode && entry.resolved.layer !== 'builtin') {
      this.setStatus(entry, 'disabled');
      return this.snapshot(entry);
    }
    if (!satisfiesApiVersion(entry.resolved.manifest.apiVersion, this.hostApiVersion)) {
      this.setStatus(
        entry,
        'error',
        `apiVersion '${entry.resolved.manifest.apiVersion}' excludes host '${this.hostApiVersion}'`,
      );
      return this.snapshot(entry);
    }
    if (!shouldEnable) {
      this.setStatus(entry, 'disabled');
      return this.snapshot(entry);
    }
    await this.activate(entry);
    return this.snapshot(entry);
  }

  /** Reorder plugins by explicit id list; unlisted plugins keep relative order. */
  reorder(orderedIds: readonly string[]): PluginSnapshot[] {
    const rank = new Map(orderedIds.map((id, index) => [id, index]));
    const entries = [...this.entries.values()];
    entries.sort((a, b) => {
      const ra = rank.get(a.resolved.id);
      const rb = rank.get(b.resolved.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.loadOrder - b.loadOrder || (a.resolved.id < b.resolved.id ? -1 : 1);
    });
    entries.forEach((entry, index) => {
      entry.loadOrder = index;
      this.persist(entry);
    });
    return this.list();
  }

  /** Stop and forget a plugin (uninstall), removing its state row. */
  async remove(pluginId: string): Promise<void> {
    const entry = this.entries.get(pluginId);
    if (!entry) return;
    if (entry.status === 'active' || entry.status === 'degraded' || entry.status === 'initialized') {
      await this.stop(entry);
    }
    if (canTransition(entry.status, 'unloaded')) {
      this.setStatus(entry, 'unloaded');
    }
    this.entries.delete(pluginId);
    this.store.remove(pluginId);
  }

  /** Stop every active plugin (server shutdown). */
  async shutdown(): Promise<void> {
    for (const entry of this.entries.values()) {
      if (entry.status === 'active' || entry.status === 'degraded' || entry.status === 'initialized') {
        await this.stop(entry);
      }
    }
  }

  private async stop(entry: Entry): Promise<void> {
    this.setStatus(entry, 'stopping');
    try {
      await entry.module?.onStop?.(this.contextFor(entry.resolved.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log?.('warn', `plugin '${entry.resolved.id}' onStop threw`, { error: message });
    }
    for (const dispose of entry.disposers.splice(0, entry.disposers.length)) {
      try {
        dispose();
      } catch {
        /* a failing disposer must not block teardown */
      }
    }
    entry.module = null;
    this.setStatus(entry, 'disabled');
  }

  /** Let a running plugin register a teardown handle (used by `onStart`). */
  onDispose(pluginId: string, dispose: () => void): void {
    this.require(pluginId).disposers.push(dispose);
  }

  private require(pluginId: string): Entry {
    const entry = this.entries.get(pluginId);
    if (!entry) throw new HttpError(404, 'NOT_FOUND', `unknown plugin '${pluginId}'`);
    return entry;
  }

  private persist(entry: Entry): void {
    this.store.save({
      id: entry.resolved.id,
      sourceType: entry.resolved.source,
      sourcePath: entry.resolved.root,
      version: pluginVersionOf(entry.resolved),
      enabled: entry.enabled,
      loadOrder: entry.loadOrder,
      priorityOverride: entry.priorityOverride,
      grantedCaps: entry.grantedCaps,
      status: entry.status,
      lastError: entry.lastError,
      updatedAt: Date.now(),
    });
  }

  private snapshot(entry: Entry): PluginSnapshot {
    const settingsResult = this.settings(entry.resolved.id);
    const manifest = entry.resolved.manifest;
    const distBase = `/api/plugins/${manifest.id}/assets`;
    const snapshot: PluginSnapshot = {
      id: manifest.id,
      displayName: manifest.displayName,
      version: pluginVersionOf(entry.resolved),
      sourceType: entry.resolved.source,
      sourcePath: entry.resolved.root,
      layer: entry.resolved.layer,
      priority: entry.priorityOverride ?? entry.resolved.priority,
      loadOrder: entry.loadOrder,
      enabled: entry.enabled,
      status: entry.status,
      lastError: entry.lastError,
      capabilities: manifest.capabilities ?? [],
      requires: manifest.requires ?? [],
      after: manifest.after ?? [],
      before: manifest.before ?? [],
      settingsSchema: manifest.settingsSchema,
      settings: settingsResult.ok ? settingsResult.value : {},
      grantedCaps: entry.grantedCaps,
      ...(manifest.client ? { clientUrl: `${distBase}/${basename(manifest.client)}` } : {}),
      ...(manifest.styles ? { stylesUrl: `${distBase}/${basename(manifest.styles)}` } : {}),
    };
    return snapshot;
  }
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}
