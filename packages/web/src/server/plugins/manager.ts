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

import { HOST_API_VERSION } from '@dirijen/web-sdk';
import type { PluginHarnessProvider } from '@dirijen/web-sdk/server';
import {
  createServerHookPipeline,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import { discoverPlugins } from './discovery.ts';
import { createPluginEventBus } from './events.ts';
import { createWebHostPorts } from './host-ports.ts';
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
  });

  let manager: PluginLifecycleManager;

  const registerCleanup = (pluginId: string, dispose: () => void): (() => void) => {
    boot.assertActivationOpen(pluginId);
    const once = makeIdempotentDispose(dispose);
    manager.onDispose(pluginId, once);
    boot.registerFinalizer(pluginId, once);
    return once;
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
    defaultTurnTimeoutMs: options.defaultTurnTimeoutMs,
    hostPorts,
    hooks,
    pluginEvents,
    harnesses: options.harnesses,
    providers,
    getManager: () => manager,
    assertActivationOpen: boot.assertActivationOpen,
    registerCleanup,
    stagedRoutes,
    stagedMiddleware,
  });

  manager = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
    contextFor,
    store,
    loadServerModule: boot.loadServerModule,
    hostApiVersion: HOST_API_VERSION,
    safeMode: options.safeMode === true,
    onSettingsUpdated: pluginEvents.publishSettingsUpdated,
    log: (level, message, data) =>
      options.logBuffer.push({ level, source: 'web', message, ...(data ? { data } : {}) }),
  });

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
    scopedDb: (pluginId: string) => createPluginScopedDb(options.db, pluginId),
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
