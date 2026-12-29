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

import { errorMessage } from '@dirijen/protocol';
import type { PluginSnapshot } from '../contracts/plugins.ts';
import type { PluginServerContext } from '../server/context.ts';
import { HttpError } from '../shared/http-error.ts';
import { validatePluginSettings } from '../shared/plugin-settings.ts';
import {
  activationExclusion,
  assertActivatable,
  assertPluginCapability,
  assertTransition,
  canTransition,
  isRunning,
  type LifecycleManagerOptions,
  type PluginLifecycleStore,
  type PluginServerModule,
  type PluginServerModuleLoader,
  type PluginStateRecord,
  pluginVersionOf,
  safeModeExcludes,
} from './lifecycle-types.ts';
import type { DirijenPluginManifest, PluginCapability, PluginLifecycleState } from './manifest.ts';
import { pluginAssetUrl } from './plugin-paths.ts';
import type { ResolvedPlugin } from './resolver.ts';
import { grantedCapabilities } from './trust.ts';

export type {
  LifecycleManagerOptions,
  PluginLifecycleStore,
  PluginServerModule,
  PluginServerModuleLoader,
  PluginSnapshot,
  PluginStateRecord,
};
export { assertPluginCapability, canTransition };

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
  /** Context created for the current activation (identity-stable through onStop). */
  context: PluginServerContext | null;
  /** Undo handles returned by `onStart` (route/hook deregistration). */
  disposers: Array<() => void>;
  /** Invalidates the prior async activation; command methods serialize per plugin. */
  activationEpoch: number;
  activationTail: Promise<void>;
  retiredEpoch: number | undefined;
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
  private readonly onActivationStart: LifecycleManagerOptions['onActivationStart'];
  private readonly onDeactivation: LifecycleManagerOptions['onDeactivation'];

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
    this.onActivationStart = options.onActivationStart;
    this.onDeactivation = options.onDeactivation;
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
        // Derive grants from the current manifest and discovery trust tier;
        // persisted grants are only a previous boot snapshot and would keep
        // stale capabilities after a plugin manifest updates.
        grantedCaps: grantedCapabilities(plugin),
        lastError: plugin.status === 'error' ? (plugin.error ?? 'quarantined during resolution') : null,
        module: null,
        context: null,
        disposers: [],
        activationEpoch: 0,
        activationTail: Promise.resolve(),
        retiredEpoch: undefined,
      });
      fallbackOrder += 1;
    }
  }

  private activationGuardOptions(): {
    safeMode: boolean;
    hostApiVersion: string | undefined;
    statusOf: (id: string) => PluginLifecycleState | undefined;
    checkRequires: true;
  } {
    return {
      safeMode: this.safeMode,
      hostApiVersion: this.hostApiVersion,
      statusOf: (id) => this.entries.get(id)?.status,
      checkRequires: true,
    };
  }

  /** Single activation guard used by boot, enable, and registerPlugin. */
  private assertActivatable(entry: Entry): void {
    assertActivatable(entry.resolved, this.activationGuardOptions());
  }

  private activationExclusion(entry: Entry) {
    return activationExclusion(entry.resolved, this.activationGuardOptions());
  }

  private isRunning(entry: Entry): boolean {
    return isRunning(entry);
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

  /** Resolved manifest for a known plugin (description/settings schema for host discovery). */
  manifestOf(pluginId: string): DirijenPluginManifest {
    return this.require(pluginId).resolved.manifest;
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
    const context = entry.context ?? this.contextFor(pluginId);
    context.scopedDb.saveSettings(validated.value);
    const onSettingsChange = entry.module?.onSettingsChange;
    if (onSettingsChange) {
      // A throwing/rejecting third-party callback must not become an unhandled
      // rejection, which terminates a default-mode Node process.
      void Promise.resolve()
        .then(() => onSettingsChange(validated.value, context))
        .catch((error) => {
          this.log?.('error', `plugin '${pluginId}' onSettingsChange threw`, {
            error: errorMessage(error),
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
      if (!entry.enabled) {
        this.setStatus(entry, 'disabled');
        continue;
      }
      try {
        this.assertActivatable(entry);
      } catch (error) {
        const message = errorMessage(error);
        if (safeModeExcludes(entry.resolved, this.safeMode)) {
          this.setStatus(entry, 'disabled');
          this.log?.('info', `plugin '${entry.resolved.id}' skipped (safe mode)`);
        } else {
          this.setStatus(entry, 'error', message);
          this.log?.('warn', `plugin '${entry.resolved.id}' failed activation guard`, {
            error: message,
          });
        }
        continue;
      }

      await this.activate(entry);
    }
    return this.list();
  }

  private async retireStaleModule(
    entry: Entry,
    epoch: number,
    module: PluginServerModule | null,
  ): Promise<void> {
    if (entry.retiredEpoch === epoch) return;
    entry.retiredEpoch = epoch;
    const context = entry.context ?? this.contextFor(entry.resolved.id);
    try {
      await module?.onStop?.(context);
    } catch {
      /* stale activation must still relinquish all contributions */
    }
    for (const dispose of entry.disposers.splice(0)) {
      try {
        dispose();
      } catch {
        /* one cleanup failure must not retain the remaining registrations */
      }
    }
    entry.module = null;
    entry.context = null;
    this.onDeactivation?.(entry.resolved.id);
  }

  private runCommand<T>(entry: Entry, operation: () => Promise<T>): Promise<T> {
    const result = entry.activationTail.then(operation);
    entry.activationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async activate(entry: Entry): Promise<void> {
    const id = entry.resolved.id;
    const epoch = ++entry.activationEpoch;
    await this.runCommand(entry, async () => {
      try {
        this.setStatus(entry, 'resolved');
        this.onActivationStart?.(id);

        const module = await this.loadServerModule(entry.resolved);
        if (entry.activationEpoch !== epoch || !entry.enabled) {
          entry.module = module;
          await this.retireStaleModule(entry, epoch, module);
          this.setStatus(entry, 'disabled');
          return;
        }
        entry.module = module;
        const context = this.contextFor(id);
        entry.context = context;

        if (module?.onLoad) await module.onLoad(context);
        if (entry.activationEpoch !== epoch || !entry.enabled) {
          await this.retireStaleModule(entry, epoch, module);
          this.setStatus(entry, 'disabled');
          return;
        }
        this.setStatus(entry, 'initialized');
        this.setStatus(entry, 'starting');

        if (module?.onStart) await module.onStart(context);
        if (entry.activationEpoch !== epoch || !entry.enabled) {
          await this.retireStaleModule(entry, epoch, module);
          this.setStatus(entry, 'disabled');
          return;
        }
        this.setStatus(entry, 'active');
        this.log?.('info', `plugin '${id}' active`, { loadOrder: entry.loadOrder });
      } catch (error) {
        const message = errorMessage(error);
        await this.retireStaleModule(entry, epoch, entry.module);
        this.setStatus(entry, 'error', message);
        this.log?.('error', `plugin '${id}' failed to start`, { error: message });
      }
    });
  }

  async disable(pluginId: string): Promise<PluginSnapshot> {
    const entry = this.require(pluginId);
    const stopsModule = this.isRunning(entry);
    // Validate an illegal transition before mutating `enabled`, so a rejected
    // disable leaves both the in-memory snapshot and persisted row unchanged.
    if (stopsModule || entry.status === 'starting') {
      entry.enabled = false;
      entry.activationEpoch += 1;
    } else {
      assertTransition(entry.status, 'disabled', entry.resolved.id);
    }
    return this.runCommand(entry, async () => {
      entry.enabled = false;
      if (entry.status === 'starting') {
        await this.retireStaleModule(entry, entry.activationEpoch, entry.module);
        this.setStatus(entry, 'disabled');
      } else if (this.isRunning(entry)) {
        await this.stop(entry);
      } else if (entry.status !== 'disabled') {
        this.setStatus(entry, 'disabled');
      } else {
        this.persist(entry);
      }
      return this.snapshot(entry);
    });
  }

  /** Re-enable a disabled/errored plugin with full safeMode, apiVersion, and requires validation. */
  async enable(pluginId: string): Promise<PluginSnapshot> {
    const entry = this.require(pluginId);
    try {
      this.assertActivatable(entry);
    } catch (error) {
      const exclusion = this.activationExclusion(entry);
      if (
        exclusion?.reason === 'api_version' &&
        entry.status !== 'error' &&
        canTransition(entry.status, 'error')
      ) {
        this.setStatus(entry, 'error', exclusion.message);
      }
      throw error;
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
      if (this.isRunning(existing)) {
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
      context: null,
      disposers: [],
      activationEpoch: 0,
      activationTail: Promise.resolve(),
      retiredEpoch: undefined,
    };
    this.entries.set(resolved.id, entry);
    this.setStatus(entry, 'validated');
    if (!shouldEnable) {
      this.setStatus(entry, 'disabled');
      return this.snapshot(entry);
    }
    try {
      this.assertActivatable(entry);
    } catch (error) {
      if (safeModeExcludes(entry.resolved, this.safeMode)) {
        this.setStatus(entry, 'disabled');
      } else {
        this.setStatus(entry, 'error', errorMessage(error));
      }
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
    if (entry.activationEpoch > 0 || this.isRunning(entry) || entry.status === 'starting') {
      entry.enabled = false;
      entry.activationEpoch += 1;
    }
    return this.runCommand(entry, async () => {
      if (this.isRunning(entry)) {
        await this.stop(entry);
      } else if (entry.status === 'starting') {
        entry.activationEpoch += 1;
        await this.retireStaleModule(entry, entry.activationEpoch, entry.module);
        this.setStatus(entry, 'disabled');
      }
      if (canTransition(entry.status, 'unloaded')) {
        this.setStatus(entry, 'unloaded');
      }
      this.entries.delete(pluginId);
      this.store.remove(pluginId);
    });
  }

  /** Stop owned runtime work while preserving the user's enabled preference for restart. */
  async shutdown(): Promise<void> {
    for (const entry of this.entries.values()) {
      await entry.activationTail;
      if (entry.status === 'starting') {
        entry.activationEpoch += 1;
        await this.retireStaleModule(entry, entry.activationEpoch, entry.module);
        this.setStatus(entry, 'disabled');
      } else if (this.isRunning(entry)) {
        await this.stop(entry);
      }
    }
  }

  private async stop(entry: Entry): Promise<void> {
    this.setStatus(entry, 'stopping');
    this.onDeactivation?.(entry.resolved.id);
    const context = entry.context ?? this.contextFor(entry.resolved.id);
    try {
      await entry.module?.onStop?.(context);
    } catch (error) {
      const message = errorMessage(error);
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
    entry.context = null;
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
    const clientUrl = pluginAssetUrl(manifest.id, manifest.client) ?? undefined;
    const stylesUrl = pluginAssetUrl(manifest.id, manifest.styles) ?? undefined;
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
      ...(clientUrl !== undefined ? { clientUrl } : {}),
      ...(stylesUrl !== undefined ? { stylesUrl } : {}),
    };
    return snapshot;
  }
}
