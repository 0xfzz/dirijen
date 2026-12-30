/**
 * Kernel-side plugin manager wiring.
 *
 * Composes discovery, the deterministic resolver, the lifecycle manager, the
 * per-plugin scoped SQLite access, and the server hook pipeline into one object
 * the `/api/plugins/*` control plane and `server.ts` drive.
 *
 * Boot order (mirrors PRD §7.3): discover (no code execution) → resolve (pure)
 * → `onLoad` per plugin in load order → `onStart` (routes/hooks) → serve. A
 * plugin that throws is quarantined (`error`) without aborting the rest.
 *
 * Cohesive seams live under `./manager/`: public contracts, bounded boot
 * isolation, capability-gated plugin context, route/middleware staging, and
 * harness-provider pre-scan.
 */

import { HOST_API_VERSION, unknownManifestKeys } from '@dirijen/web-sdk';
import type { PluginHarnessProvider, PluginHostPorts } from '@dirijen/web-sdk/server';
import {
  createAgentToolRegistry,
  createServerHookPipeline,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import { createPluginAgentToolDispatcher } from '../agent-tools/plugin-dispatch.ts';
import { TRUST_ALL_CODE } from '../code-trust.ts';
import { createAgentSessionRegistry } from './agent-session.ts';
import { discoverPlugins } from './discovery.ts';
import { createPluginEventBus } from './events.ts';
import {
  createPluginHostPortActivation,
  createWebHostPorts,
  type PluginHostPortActivation,
} from './host-ports.ts';
import { createPluginBootIsolation, makeIdempotentDispose } from './manager/boot-isolation.ts';
import type {
  PluginManager,
  PluginManagerOptions,
  PluginMiddlewareStage,
  PluginRouteMountStage,
} from './manager/contracts.ts';
import { createPluginContextFactory } from './manager/plugin-context.ts';
import { mountOverrideRoutes, mountPluginMiddleware, mountRoutes } from './manager/route-staging.ts';
import { createPluginScopedDb } from './scoped-db.ts';
import { registerHostSdkModuleResolver } from './sdk-resolver.ts';
import { createSqlitePluginLifecycleStore } from './store.ts';

export type {
  PluginManager,
  PluginManagerOptions,
  PluginMiddlewareStage,
  PluginRouteMountStage,
} from './manager/contracts.ts';
export { discoverPluginHarnessProviders } from './manager/harness-providers.ts';

registerHostSdkModuleResolver();

const DEFAULT_PLUGIN_HOOK_TIMEOUT_MS = 15_000;

export async function createPluginManager(options: PluginManagerOptions): Promise<PluginManager> {
  const discovered = await discoverPlugins(options.sources);
  for (const plugin of discovered) {
    const unknown = unknownManifestKeys(plugin.manifest);
    if (unknown.length > 0) {
      options.logBuffer.push({
        level: 'warn',
        source: 'web',
        message: `plugin '${plugin.manifest.id}' manifest has unknown keys (ignored): ${unknown.join(', ')}`,
      });
    }
  }
  const store = createSqlitePluginLifecycleStore(options.db);
  const hooks = options.hooks ?? createServerHookPipeline();
  const pluginEvents = options.pluginEvents ?? createPluginEventBus();

  const priorityOverrides = options.priorityOverrides ?? new Map<string, number>();
  const resolution = resolvePluginOrder(discovered, {
    priorityOverrides,
    onQuarantine: (plugin, reason) => {
      options.logBuffer.push({
        level: 'warn',
        source: 'web',
        message: `plugin '${plugin.id}' quarantined: ${reason}`,
      });
    },
  });

  const hostPorts = options.hostPorts ?? createWebHostPorts();
  const retiredHostPorts = createPluginHostPortActivation(hostPorts);
  retiredHostPorts.release();
  const hostActivations = new Map<string, PluginHostPortActivation & { cleanupRegistered: boolean }>();
  const beginHostActivation = (pluginId: string): void => {
    hostActivations.get(pluginId)?.release();
    hostActivations.set(pluginId, {
      ...createPluginHostPortActivation(hostPorts),
      cleanupRegistered: false,
    });
  };
  const stagedRoutes: PluginRouteMountStage[] = [];
  const stagedMiddleware: PluginMiddlewareStage[] = [];
  const providers: PluginHarnessProvider[] = (options.harnessProviders ?? []).map((p) => ({
    id: String(p.id),
  }));
  const pluginHookTimeoutMs = Math.max(
    0,
    Math.floor(options.pluginHookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS),
  );
  const boot = createPluginBootIsolation({
    logBuffer: options.logBuffer,
    timeoutMs: pluginHookTimeoutMs,
    trust: options.trust ?? TRUST_ALL_CODE,
  });

  const pluginAgentTools = createAgentToolRegistry();
  const agentSessions = createAgentSessionRegistry({
    warn: (message) => options.logBuffer.push({ level: 'warn', source: 'web', message }),
  });
  let manager: PluginLifecycleManager;
  let agentToolDispatcher: ReturnType<typeof createPluginAgentToolDispatcher> | null = null;

  const registerCleanup = (pluginId: string, dispose: () => void): (() => void) => {
    boot.assertActivationOpen(pluginId);
    const once = makeIdempotentDispose(dispose);
    manager.onDispose(pluginId, once);
    boot.registerFinalizer(pluginId, once);
    return once;
  };

  const hostPortsFor = (pluginId: string): PluginHostPorts => {
    let activation = hostActivations.get(pluginId);
    if (activation === undefined && boot.isActivationOpen(pluginId)) {
      beginHostActivation(pluginId);
      activation = hostActivations.get(pluginId);
    }
    if (activation === undefined) {
      // Lifecycle snapshots create a temporary settings context even after the
      // module has stopped. Never give that incidental context live timers.
      return retiredHostPorts.ports;
    }
    if (!activation.cleanupRegistered && boot.isActivationOpen(pluginId)) {
      activation.cleanupRegistered = true;
      registerCleanup(pluginId, activation.release);
    }
    return activation.ports;
  };

  const contextFor = createPluginContextFactory({
    db: options.db,
    dirijen: options.dirijen,
    clientState: options.clientState,
    auth: options.auth,
    logBuffer: options.logBuffer,
    version: options.version,
    startedAt: options.startedAt,
    cwd: options.cwd,
    defaultAttentionTimeoutMs: options.defaultAttentionTimeoutMs,
    hostPortsFor,
    hooks,
    pluginEvents,
    harnesses: options.harnesses,
    providers,
    getManager: () => manager,
    assertActivationOpen: boot.assertActivationOpen,
    registerCleanup,
    stagedRoutes,
    stagedMiddleware,
    agentToolsRegistry: pluginAgentTools,
    agentSessions,
    ...(options.recipeRegistry !== undefined ? { recipeRegistry: options.recipeRegistry } : {}),
  });

  manager = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
    contextFor,
    store,
    loadServerModule: boot.loadServerModule,
    hostApiVersion: HOST_API_VERSION,
    safeMode: options.safeMode === true,
    onSettingsUpdated: pluginEvents.publishSettingsUpdated,
    onActivationStart: (pluginId) => {
      pluginAgentTools.beginGeneration(pluginId);
      beginHostActivation(pluginId);
    },
    onDeactivation: (pluginId) => {
      const activation = hostActivations.get(pluginId);
      hostActivations.delete(pluginId);
      // A context-bound activation is released by its normal disposer after
      // onStop. Loads that failed before receiving a context have no disposer.
      if (activation !== undefined && !activation.cleanupRegistered) activation.release();
      pluginAgentTools.endGeneration(pluginId);
      agentToolDispatcher?.cancelPluginCalls(pluginId);
      agentToolDispatcher?.grantStore.evictPlugin(pluginId);
    },
    log: (level, message, data) =>
      options.logBuffer.push({ level, source: 'web', message, ...(data ? { data } : {}) }),
  });

  const dispatcher = createPluginAgentToolDispatcher({
    registry: pluginAgentTools,
    ...(options.autoModes !== undefined ? { autoModes: options.autoModes } : {}),
    hooks,
    logBuffer: options.logBuffer,
    events: pluginEvents,
    listPlugins: () => manager.list(),
    getPluginManifest: (pluginId) => manager.manifestOf(pluginId),
    getPluginSettings: (pluginId) => {
      const settings = manager.settings(pluginId);
      return settings.ok ? settings.value : {};
    },
    scopedDb: (pluginId) => createPluginScopedDb(options.db, pluginId),
    defaultCwd: options.cwd,
  });
  agentToolDispatcher = dispatcher;

  await manager.boot();

  const orderRankMap = (): Map<string, number> =>
    new Map(manager.list().map((snapshot, index) => [snapshot.id, index]));

  return {
    hooks,
    manager,
    sources: options.sources,
    safeMode: options.safeMode === true,
    events: pluginEvents,
    cwd: options.cwd,
    agentTools: pluginAgentTools,
    agentToolDispatcher: dispatcher,
    agentSessions,
    scopedDb: (pluginId: string) => createPluginScopedDb(options.db, pluginId),
    pruneSessionState: (sessionId: string): number => {
      const normalized = sessionId.trim();
      if (normalized === '') return 0;
      const result = options.db
        .prepare('DELETE FROM plugin_kv WHERE scope_key = ?')
        .run(`session:${normalized}`);
      return Number(result.changes);
    },
    list: () => manager.list(),
    bootstrap: () => manager.activeClientPlugins(),
    mountOverrideRoutes(app) {
      mountOverrideRoutes(app, stagedRoutes, orderRankMap);
    },
    mountRoutes(app) {
      mountRoutes(app, stagedRoutes, orderRankMap);
    },
    mountMiddleware(app) {
      mountPluginMiddleware(app, stagedMiddleware, orderRankMap);
    },
  };
}

/** Convenience alias used by `server.ts` and tests. */
export type { PluginSnapshot } from '@dirijen/web-sdk/server';
