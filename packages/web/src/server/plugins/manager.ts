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
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { Dirijen } from '@dirijen/core';
import { CONTRACT_VERSION } from '@dirijen/core';
import type { PluginCapability } from '@dirijen/web-sdk';
import type {
  PluginHarnessProvider,
  PluginServerContext,
  PluginServerModule,
  PluginSnapshot,
  PluginWireServices,
  ResolvedPlugin,
  ServerHookPipeline,
} from '@dirijen/web-sdk/server';
import {
  assertPluginCapability,
  createServerHookPipeline,
  grantedCapabilities,
  HttpError,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { AuthService } from '../auth.ts';
import type { ClientState } from '../client-state.ts';
import * as filesService from '../files/files.ts';
import { isPathInside } from '../files/fs-safety.ts';
import * as gitService from '../git/git-panel.ts';
import type { HarnessProvider } from '../harness-registry.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { toMarkdown } from '../transcript-markdown.ts';
import { discoverPlugins, type PluginSource } from './discovery.ts';
import { publishPluginEvent, publishPluginSettingsUpdated } from './events.ts';
import { createPluginScopedDb } from './scoped-db.ts';
import { createSqlitePluginLifecycleStore } from './store.ts';

export interface PluginManagerOptions {
  readonly db: DatabaseSync;
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly auth: AuthService;
  readonly logBuffer: LogBuffer;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  readonly defaultTurnTimeoutMs: number;
  readonly sources: readonly PluginSource[];
  /** `--safe-mode`: only `layer === 'builtin'` plugins boot. */
  readonly safeMode?: boolean;
  /** Provider ids the harness registry contributes (informational for plugins). */
  readonly harnessProviders?: readonly { id: string }[];
  /** CLI/config priority overrides for conflict resolution. */
  readonly priorityOverrides?: ReadonlyMap<string, number>;
}

export interface PluginRouteMountStage {
  readonly pluginId: string;
  readonly path: string;
  readonly override: boolean;
  readonly app: Hono;
}

export interface PluginMiddlewareStage {
  readonly pluginId: string;
  readonly path: string;
  readonly middleware: MiddlewareHandler;
}

export interface PluginManager {
  readonly hooks: ServerHookPipeline;
  readonly manager: PluginLifecycleManager;
  readonly sources: readonly PluginSource[];
  readonly safeMode: boolean;
  list(): PluginSnapshot[];
  bootstrap(): PluginSnapshot[];
  /** Mount active `wire:override` plugin sub-apps ahead of host routes. */
  mountOverrideRoutes(app: Hono): void;
  /** Mount active non-override plugin sub-apps behind control-plane routes. */
  mountRoutes(app: Hono): void;
  /** Mount staged plugin middleware before host routes. */
  mountMiddleware(app: Hono): void;
}

/**
 * Resolve a manifest-declared entry to an absolute path, or `null` when it is
 * missing or escapes the plugin root. `realpath` also rejects a symlink that
 * points outside the root, so a plugin directory stays a self-contained trust
 * boundary (mirrors the asset route's containment check).
 */
function resolveContainedEntry(root: string, entry: string): string | null {
  let rootReal: string;
  try {
    rootReal = realpathSync(resolve(root));
  } catch {
    return null;
  }
  const candidate = resolve(rootReal, entry);
  if (!isPathInside(rootReal, candidate)) return null;
  let candidateReal: string;
  try {
    candidateReal = realpathSync(candidate);
  } catch {
    return null;
  }
  return isPathInside(rootReal, candidateReal) ? candidateReal : null;
}

/** Dynamically import a plugin's built server entry, if present. */
async function loadServerModule(plugin: ResolvedPlugin): Promise<PluginServerModule | null> {
  const entry = plugin.manifest.server;
  if (!entry) return null;
  const entryPath = resolveContainedEntry(plugin.root, entry);
  if (!entryPath) return null;
  const imported = (await import(pathToFileURL(entryPath).href)) as Record<string, unknown>;
  const candidate = imported.default ?? imported;
  if (typeof candidate !== 'object' || candidate === null) return null;
  return candidate as PluginServerModule;
}

/** Pre-scan enabled `harness:provider` plugins before `createDirijen` starts. */
export async function discoverPluginHarnessProviders(options: {
  readonly db: DatabaseSync;
  readonly sources: readonly PluginSource[];
  readonly safeMode?: boolean;
}): Promise<HarnessProvider[]> {
  const discovered = await discoverPlugins(options.sources);
  const store = createSqlitePluginLifecycleStore(options.db);
  const resolved = resolvePluginOrder(discovered);
  const out: HarnessProvider[] = [];

  for (const plugin of resolved.order) {
    if (options.safeMode === true && plugin.layer !== 'builtin') continue;
    const persisted = store.load(plugin.id);
    if (persisted?.enabled === false) continue;
    const caps = grantedCapabilities(plugin, persisted?.grantedCaps);
    if (!caps.includes('harness:provider')) continue;

    try {
      const entry = plugin.manifest.server;
      if (!entry) continue;
      const entryPath = resolveContainedEntry(plugin.root, entry);
      if (!entryPath) continue;
      const mod = (await import(pathToFileURL(entryPath).href)) as {
        harnessProvider?: HarnessProvider;
        harnessProviders?: readonly HarnessProvider[];
        default?: { harnessProvider?: HarnessProvider; harnessProviders?: readonly HarnessProvider[] };
      };
      const single = mod.harnessProvider ?? mod.default?.harnessProvider;
      const multi = mod.harnessProviders ?? mod.default?.harnessProviders;
      if (single) out.push(single);
      if (multi) out.push(...multi);
    } catch {
      // Malformed provider plugins are isolated later during full plugin boot.
    }
  }
  return out;
}

function normalizePrefix(path: string): string {
  const trimmed = path.trim();
  if (trimmed === '' || trimmed === '/') return '/';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

function isProtectedControlPlanePath(path: string, pluginId: string): boolean {
  const ownPrefix = `/api/plugins/${pluginId}`;
  if (path === ownPrefix || path.startsWith(`${ownPrefix}/`)) return false;
  return (
    path === '/api/auth' ||
    path.startsWith('/api/auth/') ||
    path === '/api/plugins' ||
    path.startsWith('/api/plugins/')
  );
}

function isOwnPluginPath(path: string, pluginId: string): boolean {
  const ownPrefix = `/api/plugins/${pluginId}`;
  return path === ownPrefix || path.startsWith(`${ownPrefix}/`);
}

function matchesPrefix(prefix: string, reqPath: string): boolean {
  if (prefix === '/') return true;
  return reqPath === prefix || reqPath.startsWith(`${prefix}/`);
}

async function dispatchHonoStages(
  stages: readonly PluginRouteMountStage[],
  c: Context,
  orderRank: ReadonlyMap<string, number>,
): Promise<Response | undefined> {
  const sorted = [...stages].sort(
    (a, b) => (orderRank.get(a.pluginId) ?? 0) - (orderRank.get(b.pluginId) ?? 0),
  );
  const reqPath = c.req.path;
  for (const stage of sorted) {
    if (!matchesPrefix(stage.path, reqPath)) continue;
    const subPath = stage.path === '/' ? reqPath : reqPath.slice(stage.path.length) || '/';
    if (stage.app.router.match(c.req.method, subPath)[0].length === 0) continue;
    const url = new URL(c.req.url);
    url.pathname = subPath;
    const subReq = new Request(url.toString(), c.req.raw);
    return await stage.app.fetch(subReq, c.env);
  }
  return undefined;
}

export async function createPluginManager(options: PluginManagerOptions): Promise<PluginManager> {
  const discovered = await discoverPlugins(options.sources);
  const store = createSqlitePluginLifecycleStore(options.db);
  const hooks = createServerHookPipeline();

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

  const wire: PluginWireServices = {
    dirijen: options.dirijen,
    clientState: options.clientState,
    logBuffer: options.logBuffer,
    auth: options.auth,
    version: options.version,
    startedAt: options.startedAt,
    cwd: options.cwd,
    defaultTurnTimeoutMs: options.defaultTurnTimeoutMs,
  };

  const stagedRoutes: PluginRouteMountStage[] = [];
  const stagedMiddleware: PluginMiddlewareStage[] = [];
  const providers: PluginHarnessProvider[] = (options.harnessProviders ?? []).map((p) => ({
    id: String(p.id),
  }));

  let manager: PluginLifecycleManager;

  const contextFor = (pluginId: string): PluginServerContext => {
    const assertCap = (cap: PluginCapability, action: string): void => {
      const granted = manager.get(pluginId).grantedCaps;
      assertPluginCapability(pluginId, granted, cap, action);
    };

    const rawScopedDb = createPluginScopedDb(options.db, pluginId);
    const scopedDb: PluginServerContext['scopedDb'] = {
      ...rawScopedDb,
      migrate(version, up) {
        assertCap('db:own-tables', 'run scopedDb migrations');
        return rawScopedDb.migrate(version, up);
      },
    };

    const pluginHooks: ServerHookPipeline = {
      use(name, handler, hookOpts) {
        if (!name.startsWith(`plugin.${pluginId}.`)) {
          assertCap('hooks:core', `register core hook '${name}'`);
        }
        const dispose = hooks.use(name, handler, {
          id: hookOpts?.id ?? `${pluginId}:${name}`,
          ...(hookOpts?.priority !== undefined ? { priority: hookOpts.priority } : {}),
        });
        manager.onDispose(pluginId, dispose);
        return dispose;
      },
      run: hooks.run.bind(hooks),
      names: hooks.names.bind(hooks),
      handlers: hooks.handlers.bind(hooks),
      size: hooks.size.bind(hooks),
    };

    return {
      dirijen: options.dirijen,
      clientState: options.clientState,
      auth: options.auth,
      logBuffer: options.logBuffer,
      // The raw kernel `DatabaseSync` is a privileged handle: gate it behind
      // `db:own-tables` so an untrusted plugin cannot read or write host rows.
      // The scoped DB (KV/settings/migrations) remains available regardless.
      db: {
        get db() {
          assertCap('db:own-tables', 'access the kernel database handle');
          return options.db;
        },
        dbPath: null,
        owned: false,
      },
      scopedDb,
      wire,
      hooks: pluginHooks,
      harness: {
        get providers() {
          return [...providers];
        },
        registerProvider(provider) {
          assertCap('harness:provider', 'register a harness provider');
          providers.push(provider);
          const dispose = (): void => {
            const idx = providers.indexOf(provider);
            if (idx >= 0) providers.splice(idx, 1);
          };
          manager.onDispose(pluginId, dispose);
          return dispose;
        },
      },
      events: {
        publish(type, data, eventOpts) {
          assertCap('events:publish', 'publish plugin SSE events');
          void hooks
            .run('events.onPublish', {
              stream: 'plugin',
              pluginId,
              event: { type, data },
              sessionId: eventOpts?.sessionId ?? null,
            })
            .then((hooked) => {
              const payload = hooked as {
                cancel?: boolean;
                event?: { type?: string; data?: unknown };
                sessionId?: string | null;
              };
              if (payload?.cancel === true) return;
              publishPluginEvent(
                pluginId,
                payload?.event?.type ?? type,
                payload?.event?.data !== undefined ? payload.event.data : data,
                { sessionId: payload?.sessionId ?? eventOpts?.sessionId },
              );
            })
            .catch((error) => {
              // A throwing third-party hook must not become an unhandled rejection.
              options.logBuffer.push({
                level: 'error',
                source: 'web',
                message: `plugin '${pluginId}' events.onPublish hook threw`,
                data: { error: error instanceof Error ? error.message : String(error) },
              });
            });
        },
      },
      services: {
        files: filesService,
        git: gitService,
        transcriptMarkdown: { toMarkdown },
      },
      routes: {
        mount(path, subApp) {
          const normalized = normalizePrefix(path);
          // A catch-all prefix would shadow every non-control-plane host route.
          // It is never needed for a plugin's own namespace and cannot be
          // narrow, so refuse it outright regardless of declared capabilities.
          if (normalized === '/') {
            throw new HttpError(
              403,
              'CAPABILITY_DENIED',
              `plugin '${pluginId}' cannot mount a catch-all route at '/'`,
            );
          }
          if (isProtectedControlPlanePath(normalized, pluginId)) {
            throw new HttpError(
              403,
              'CAPABILITY_DENIED',
              `plugin '${pluginId}' cannot mount routes on protected path '${normalized}'`,
            );
          }
          const isOverride = !isOwnPluginPath(normalized, pluginId);
          assertCap(
            isOverride ? 'wire:override' : 'wire:routes',
            isOverride ? `override host route '${normalized}'` : `mount route '${normalized}'`,
          );
          const stage: PluginRouteMountStage = {
            pluginId,
            path: normalized,
            override: isOverride,
            app: subApp,
          };
          stagedRoutes.push(stage);
          manager.onDispose(pluginId, () => {
            const idx = stagedRoutes.indexOf(stage);
            if (idx >= 0) stagedRoutes.splice(idx, 1);
          });
        },
        use(path, middleware) {
          const normalized = normalizePrefix(path);
          const isOverride = !isOwnPluginPath(normalized, pluginId);
          assertCap(
            isOverride ? 'wire:override' : 'wire:routes',
            isOverride ? `mount middleware on '${normalized}'` : `mount plugin middleware '${normalized}'`,
          );
          const stage: PluginMiddlewareStage = { pluginId, path: normalized, middleware };
          stagedMiddleware.push(stage);
          manager.onDispose(pluginId, () => {
            const idx = stagedMiddleware.indexOf(stage);
            if (idx >= 0) stagedMiddleware.splice(idx, 1);
          });
        },
      },
    } satisfies PluginServerContext;
  };

  manager = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
    contextFor,
    store,
    loadServerModule,
    hostApiVersion: `${CONTRACT_VERSION}.0.0`,
    safeMode: options.safeMode === true,
    onSettingsUpdated: publishPluginSettingsUpdated,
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
    list: () => manager.list(),
    bootstrap: () => manager.activeClientPlugins(),
    mountOverrideRoutes(app) {
      app.use('/api/*', async (c, next) => {
        if (
          c.req.path.startsWith('/api/plugins/') ||
          c.req.path === '/api/plugins' ||
          c.req.path.startsWith('/api/auth/')
        ) {
          await next();
          return;
        }
        const overrides = stagedRoutes.filter((stage) => stage.override);
        if (overrides.length > 0) {
          const res = await dispatchHonoStages(overrides, c, orderRankMap());
          if (res !== undefined) return res;
        }
        await next();
      });
    },
    mountRoutes(app) {
      app.use('/api/plugins/*', async (c, next) => {
        const ownStages = stagedRoutes.filter((stage) => !stage.override);
        if (ownStages.length > 0) {
          const res = await dispatchHonoStages(ownStages, c, orderRankMap());
          if (res !== undefined) return res;
        }
        await next();
      });
    },
    mountMiddleware(app) {
      app.use('*', async (c, next) => {
        const rank = orderRankMap();
        const matching = [...stagedMiddleware]
          .filter((stage) => matchesPrefix(stage.path, c.req.path))
          .sort((a, b) => (rank.get(a.pluginId) ?? 0) - (rank.get(b.pluginId) ?? 0));
        if (matching.length === 0) {
          await next();
          return;
        }
        let idx = 0;
        const dispatch = async (): Promise<void> => {
          const stage = matching[idx++];
          if (!stage) {
            await next();
            return;
          }
          await stage.middleware(c, dispatch);
        };
        await dispatch();
      });
    },
  };
}

/** Convenience alias used by `server.ts` and tests. */
export type { PluginSnapshot };
