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

import { importContainedModule, resolveContainedEntry } from '@dirijen/platform';
import type { Dirijen } from '@dirijen/protocol';
import { CONTRACT_VERSION, errorMessage } from '@dirijen/protocol';
import type { PluginCapability } from '@dirijen/web-sdk';
import { registerPromptReferenceKind } from '@dirijen/web-sdk';
import type {
  PluginFilesService,
  PluginGitService,
  PluginHarnessProvider,
  PluginScopedDb,
  PluginScopedLogger,
  PluginServerContext,
  PluginServerModule,
  PluginSnapshot,
  PluginTranscriptMarkdown,
  PluginWireServices,
  ResolvedPlugin,
  ServerHookPipeline,
  SqlDatabase,
} from '@dirijen/web-sdk/server';
import {
  assertPluginCapability,
  createServerHookPipeline,
  grantedCapabilities,
  HttpError,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import { Cause, Duration, Effect, Exit, Option, Scope } from 'effect';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { AuthService } from '../auth.ts';
import type { ClientState } from '../client-state.ts';
import * as filesService from '../files/files.ts';
import * as gitService from '../git/git-panel.ts';
import type { HarnessProvider } from '../harness-registry.ts';
import type { AdapterHarnessManager } from '../harnesses/manager.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { registerBlockFormatter, toMarkdown } from '../transcript-markdown.ts';
import { discoverPlugins, type PluginSource } from './discovery.ts';
import { type PluginBootHook, PluginBootHookError, PluginBootTimeoutError } from './errors.ts';
import { createPluginEventBus, type PluginEventBus } from './events.ts';
import { createPluginAuthService, createPluginClientState } from './readonly-ports.ts';
import { createPluginScopedDb } from './scoped-db.ts';
import { registerHostSdkModuleResolver } from './sdk-resolver.ts';
import { createSqlitePluginLifecycleStore } from './store.ts';

export interface PluginManagerOptions {
  readonly db: SqlDatabase;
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
  /**
   * The harness control plane. When present, a `harness:provider` plugin's
   * adapters register with core IMMEDIATELY and unregister when the plugin is
   * disabled, reloaded or uninstalled — no server restart.
   */
  readonly harnesses?: AdapterHarnessManager;
  /** Share one hook pipeline with the harness manager (defaults to a fresh one). */
  readonly hooks?: ServerHookPipeline;
  /** CLI/config priority overrides for conflict resolution. */
  readonly priorityOverrides?: ReadonlyMap<string, number>;
  /** Optional instance-scoped plugin event bus (defaults to a fresh bus). */
  readonly pluginEvents?: PluginEventBus;
  /** Maximum time a plugin `onLoad`/`onStart` hook may run before quarantine. */
  readonly pluginHookTimeoutMs?: number;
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
  readonly events: PluginEventBus;
  scopedDb(pluginId: string): PluginScopedDb;
  list(): PluginSnapshot[];
  bootstrap(): PluginSnapshot[];
  /** Mount active `wire:override` plugin sub-apps ahead of host routes. */
  mountOverrideRoutes(app: Hono): void;
  /** Mount active non-override plugin sub-apps behind control-plane routes. */
  mountRoutes(app: Hono): void;
  /** Mount staged plugin middleware before host routes. */
  mountMiddleware(app: Hono): void;
}

registerHostSdkModuleResolver();

/** Dynamically import a plugin's built server entry, if present. */
async function loadServerModule(plugin: ResolvedPlugin): Promise<PluginServerModule | null> {
  registerHostSdkModuleResolver();
  const entry = plugin.manifest.server;
  if (!entry) return null;
  const entryPath = resolveContainedEntry(plugin.root, entry);
  if (!entryPath) return null;
  const imported = await importContainedModule<Record<string, unknown>>(entryPath);
  const candidate = imported['default'] ?? imported;
  if (typeof candidate !== 'object' || candidate === null) return null;
  return candidate as PluginServerModule;
}

/** Pre-scan enabled `harness:provider` plugins before `createDirijen` starts. */
export async function discoverPluginHarnessProviders(options: {
  readonly db: SqlDatabase;
  readonly sources: readonly PluginSource[];
  readonly safeMode?: boolean;
  readonly logBuffer?: LogBuffer;
}): Promise<HarnessProvider[]> {
  registerHostSdkModuleResolver();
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
      const mod = await importContainedModule<{
        harnessProvider?: HarnessProvider;
        harnessProviders?: readonly HarnessProvider[];
        default?: { harnessProvider?: HarnessProvider; harnessProviders?: readonly HarnessProvider[] };
      }>(entryPath);
      const single = mod.harnessProvider ?? mod.default?.harnessProvider;
      const multi = mod.harnessProviders ?? mod.default?.harnessProviders;
      if (single) out.push(single);
      if (multi) out.push(...multi);
    } catch (error) {
      // Malformed provider plugins are isolated later during full plugin boot.
      options.logBuffer?.push({
        level: 'warn',
        source: 'web',
        message: `failed to pre-load harness provider plugin '${plugin.id}'`,
        data: { error: errorMessage(error) },
      });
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
  const ownPrefix = pluginId === '' ? null : `/api/plugins/${pluginId}`;
  if (ownPrefix !== null && (path === ownPrefix || path.startsWith(`${ownPrefix}/`))) return false;
  return (
    path === '/api/auth' ||
    path.startsWith('/api/auth/') ||
    path === '/api/plugins' ||
    path.startsWith('/api/plugins/') ||
    path === '/api/adapters' ||
    path.startsWith('/api/adapters/')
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

const UNMATCHED_STAGE_HEADER = 'x-dirijen-plugin-unmatched';

function wrapPluginSubApp(subApp: Hono): Hono {
  const wrapper = new Hono();
  wrapper.route('/', subApp);
  wrapper.notFound((_c) => new Response(null, { status: 404, headers: { [UNMATCHED_STAGE_HEADER]: '1' } }));
  return wrapper;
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
    const url = new URL(c.req.url);
    url.pathname = subPath;
    const subReq = new Request(url.toString(), c.req.raw);
    const res = await stage.app.fetch(subReq, c.env);
    if (res.headers.get(UNMATCHED_STAGE_HEADER) === '1') continue;
    return res;
  }
  return undefined;
}

const DEFAULT_PLUGIN_HOOK_TIMEOUT_MS = 15_000;

function makeIdempotentDispose(dispose: () => void): () => void {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      dispose();
    } catch {
      // Cleanup from a failed/timed-out third-party plugin is best-effort.
    }
  };
}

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

  // Plugins only ever see these read-only facades, never the mutable services.
  const pluginClientState = createPluginClientState(options.clientState);
  const pluginAuth = createPluginAuthService(options.auth);

  const wire: PluginWireServices = {
    dirijen: options.dirijen,
    clientState: pluginClientState,
    logBuffer: options.logBuffer,
    auth: pluginAuth,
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
  const pluginHookTimeoutMs = Math.max(
    0,
    Math.floor(options.pluginHookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS),
  );

  // One child scope per plugin activation. Registrations add idempotent
  // disposers to both the lifecycle manager (normal stop) and this scope
  // (immediate rollback on a failed/timed-out boot). A closed scope rejects
  // late registrations from a promise that outlived its timeout.
  const activationStates = new Map<string, { open: boolean; scope: Scope.Closeable }>();

  const closeActivation = async (pluginId: string): Promise<void> => {
    const state = activationStates.get(pluginId);
    if (state === undefined) return;
    state.open = false;
    await Effect.runPromise(Scope.close(state.scope, Exit.void)).catch(() => undefined);
  };

  const assertActivationOpen = (pluginId: string): void => {
    const state = activationStates.get(pluginId);
    if (state !== undefined && !state.open) {
      throw new HttpError(409, 'INVALID_STATE', `plugin '${pluginId}' is no longer booting`);
    }
  };

  /** Run one third-party boot stage in a bounded Effect and quarantine on failure. */
  const runTimedStage = async <A>(
    pluginId: string,
    hook: PluginBootHook,
    work: () => A | Promise<A>,
  ): Promise<A> => {
    const program = Effect.tryPromise({
      try: async () => await work(),
      catch: (cause) =>
        new PluginBootHookError({
          pluginId,
          hook,
          cause,
          message: `plugin '${pluginId}' ${hook} failed: ${errorMessage(cause)}`,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(pluginHookTimeoutMs),
        orElse: () =>
          Effect.fail(
            new PluginBootTimeoutError({
              pluginId,
              hook,
              timeoutMs: pluginHookTimeoutMs,
              message: `plugin '${pluginId}' ${hook} timed out after ${pluginHookTimeoutMs}ms`,
            }),
          ),
      }),
    );
    const exit = await Effect.runPromiseExit(program);
    if (Exit.isSuccess(exit)) return exit.value;
    await closeActivation(pluginId);
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) {
      const failure = expected.value;
      options.logBuffer.push({
        level: 'warn',
        source: 'web',
        message: `plugin '${pluginId}' ${hook} quarantined`,
        data: {
          reason: failure._tag,
          hook: failure.hook,
          ...(failure._tag === 'PluginBootTimeoutError' ? { timeoutMs: failure.timeoutMs } : {}),
        },
      });
      throw failure;
    }
    options.logBuffer.push({
      level: 'error',
      source: 'web',
      message: `plugin '${pluginId}' ${hook} crashed`,
      data: { cause: Cause.pretty(exit.cause) },
    });
    throw Cause.squash(exit.cause);
  };

  /** Import a plugin module and wrap its boot hooks in isolated, bounded Effects. */
  const loadTimedPluginModule = async (plugin: ResolvedPlugin): Promise<PluginServerModule | null> => {
    await closeActivation(plugin.id);
    const scope = await Effect.runPromise(Scope.make());
    activationStates.set(plugin.id, { open: true, scope });
    let module: PluginServerModule | null;
    try {
      module = await runTimedStage(plugin.id, 'load', () => loadServerModule(plugin));
    } catch (error) {
      await closeActivation(plugin.id);
      throw error;
    }
    if (module === null) {
      await closeActivation(plugin.id);
      return null;
    }

    const originalOnLoad = module.onLoad;
    const originalOnStart = module.onStart;
    const originalOnStop = module.onStop;
    return {
      ...(originalOnLoad
        ? {
            onLoad: (ctx: PluginServerContext) =>
              runTimedStage(plugin.id, 'onLoad', () => originalOnLoad.call(module, ctx)),
          }
        : {}),
      ...(originalOnStart
        ? {
            onStart: (ctx: PluginServerContext) =>
              runTimedStage(plugin.id, 'onStart', () => originalOnStart.call(module, ctx)),
          }
        : {}),
      onStop: async (ctx: PluginServerContext) => {
        try {
          if (originalOnStop) await originalOnStop.call(module, ctx);
        } finally {
          await closeActivation(plugin.id);
        }
      },
      ...(module.onSettingsChange ? { onSettingsChange: module.onSettingsChange } : {}),
    };
  };

  let manager: PluginLifecycleManager;

  const contextFor = (pluginId: string): PluginServerContext => {
    const assertCap = (cap: PluginCapability, action: string): void => {
      const granted = manager.get(pluginId).grantedCaps;
      assertPluginCapability(pluginId, granted, cap, action);
    };

    const registerCleanup = (dispose: () => void): (() => void) => {
      assertActivationOpen(pluginId);
      const once = makeIdempotentDispose(dispose);
      manager.onDispose(pluginId, once);
      const state = activationStates.get(pluginId);
      if (state !== undefined) {
        Effect.runSync(Scope.addFinalizer(state.scope, Effect.sync(once)));
      }
      return once;
    };

    const rawScopedDb = createPluginScopedDb(options.db, pluginId);
    const scopedDb: PluginServerContext['scopedDb'] = {
      ...rawScopedDb,
      migrate(version, up) {
        assertCap('db:own-tables', 'run scopedDb migrations');
        return rawScopedDb.migrate(version, up);
      },
    };
    const logSource = `plugin:${pluginId}` as const;
    const scopedLog: PluginScopedLogger = Object.freeze<PluginScopedLogger>({
      debug: (message, data) =>
        options.logBuffer.push({ level: 'debug', source: logSource, message, ...(data ? { data } : {}) }),
      info: (message, data) =>
        options.logBuffer.push({ level: 'info', source: logSource, message, ...(data ? { data } : {}) }),
      warn: (message, data) =>
        options.logBuffer.push({ level: 'warn', source: logSource, message, ...(data ? { data } : {}) }),
      error: (message, data) =>
        options.logBuffer.push({ level: 'error', source: logSource, message, ...(data ? { data } : {}) }),
    });

    const pluginHooks: ServerHookPipeline = {
      use(name, handler, hookOpts) {
        assertActivationOpen(pluginId);
        if (!name.startsWith(`plugin.${pluginId}.`)) {
          assertCap('hooks:core', `register core hook '${name}'`);
        }
        const dispose = hooks.use(name, handler, {
          id: hookOpts?.id ?? `${pluginId}:${name}`,
          ...(hookOpts?.priority !== undefined ? { priority: hookOpts.priority } : {}),
        });
        return registerCleanup(dispose);
      },
      run: hooks.run.bind(hooks),
      names: hooks.names.bind(hooks),
      handlers: hooks.handlers.bind(hooks),
      size: hooks.size.bind(hooks),
    };

    return {
      dirijen: options.dirijen,
      clientState: pluginClientState,
      auth: pluginAuth,
      logBuffer: options.logBuffer,
      log: scopedLog,
      // The raw kernel `SqlDatabase` is a privileged handle: gate it behind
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
        listManaged: () => options.harnesses?.list() ?? Promise.resolve([]),
        getManaged: (id) =>
          options.harnesses ? options.harnesses.get(id).catch(() => null) : Promise.resolve(null),
        registerProvider(provider) {
          assertActivationOpen(pluginId);
          assertCap('harness:provider', 'register a harness provider');
          providers.push(provider);
          // The contribution is registered with CORE now (source `'plugin'`), and
          // the same disposer unregisters it on disable/reload/uninstall.
          let disposeHarness: (() => void) | undefined;
          try {
            disposeHarness = options.harnesses?.registerPluginProvider(pluginId, provider);
          } catch (error) {
            const idx = providers.indexOf(provider);
            if (idx >= 0) providers.splice(idx, 1);
            throw error;
          }
          const dispose = (): void => {
            const idx = providers.indexOf(provider);
            if (idx >= 0) providers.splice(idx, 1);
            disposeHarness?.();
          };
          return registerCleanup(dispose);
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
              const publishSessionId = payload?.sessionId ?? eventOpts?.sessionId;
              pluginEvents.publish(
                pluginId,
                payload?.event?.type ?? type,
                payload?.event?.data !== undefined ? payload.event.data : data,
                ...(publishSessionId !== undefined ? [{ sessionId: publishSessionId }] : []),
              );
            })
            .catch((error) => {
              // A throwing third-party hook must not become an unhandled rejection.
              options.logBuffer.push({
                level: 'error',
                source: 'web',
                message: `plugin '${pluginId}' events.onPublish hook threw`,
                data: { error: errorMessage(error) },
              });
            });
        },
      },
      services: {
        files: Object.freeze<PluginFilesService>({
          listDirectory: (root, rel, includeHidden) => filesService.listDirectory(root, rel, includeHidden),
          readText: (root, rel) => filesService.readText(root, rel),
        }),
        git: Object.freeze<PluginGitService>({
          readGitHistory: (root) => gitService.readGitHistory(root),
          readGitStatus: (root, scope) => gitService.readGitStatus(root, scope),
        }),
        transcriptMarkdown: Object.freeze<PluginTranscriptMarkdown>({
          toMarkdown,
          registerFormatter: (type, formatter, fmtOpts) => {
            assertActivationOpen(pluginId);
            assertCap('display:translate', `register transcript markdown formatter '${type}'`);
            const dispose = registerBlockFormatter(type, formatter, {
              layer: manager.get(pluginId).layer as 'user' | 'builtin',
              priority: fmtOpts?.priority ?? 10,
              pluginId,
            });
            return registerCleanup(dispose);
          },
        }),
      },
      promptReferences: {
        register(spec, registerOpts) {
          assertActivationOpen(pluginId);
          assertCap('composer:providers', `register prompt reference kind '${spec.kind}'`);
          const dispose = registerPromptReferenceKind(spec, {
            pluginId,
            layer: manager.get(pluginId).layer as 'user' | 'builtin',
            ...(registerOpts?.priority !== undefined ? { priority: registerOpts.priority } : {}),
          });
          return registerCleanup(dispose);
        },
      },
      routes: {
        mount(path, subApp) {
          assertActivationOpen(pluginId);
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
            app: wrapPluginSubApp(subApp),
          };
          stagedRoutes.push(stage);
          registerCleanup(() => {
            const idx = stagedRoutes.indexOf(stage);
            if (idx >= 0) stagedRoutes.splice(idx, 1);
          });
        },
        use(path, middleware) {
          assertActivationOpen(pluginId);
          const normalized = normalizePrefix(path);
          if (isProtectedControlPlanePath(normalized, pluginId)) {
            throw new HttpError(
              403,
              'CAPABILITY_DENIED',
              `plugin '${pluginId}' cannot mount middleware on protected path '${normalized}'`,
            );
          }
          const isOverride = !isOwnPluginPath(normalized, pluginId);
          assertCap(
            isOverride ? 'wire:override' : 'wire:routes',
            isOverride ? `mount middleware on '${normalized}'` : `mount plugin middleware '${normalized}'`,
          );
          const stage: PluginMiddlewareStage = { pluginId, path: normalized, middleware };
          stagedMiddleware.push(stage);
          registerCleanup(() => {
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
    loadServerModule: loadTimedPluginModule,
    hostApiVersion: `${CONTRACT_VERSION}.0.0`,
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
    scopedDb: (pluginId: string) => createPluginScopedDb(options.db, pluginId),
    list: () => manager.list(),
    bootstrap: () => manager.activeClientPlugins(),
    mountOverrideRoutes(app) {
      app.use('/api/*', async (c, next) => {
        if (stagedRoutes.length === 0 || isProtectedControlPlanePath(c.req.path, '')) {
          await next();
          return;
        }
        const overrides = stagedRoutes.filter((stage) => stage.override);
        if (overrides.length > 0) {
          const res = await dispatchHonoStages(overrides, c, orderRankMap());
          if (res !== undefined) return res;
        }
        await next();
        return undefined;
      });
    },
    mountRoutes(app) {
      app.use('/api/plugins/*', async (c, next) => {
        if (stagedRoutes.length > 0) {
          const ownStages = stagedRoutes.filter((stage) => !stage.override);
          if (ownStages.length > 0) {
            const res = await dispatchHonoStages(ownStages, c, orderRankMap());
            if (res !== undefined) return res;
          }
        }
        await next();
        return undefined;
      });
    },
    mountMiddleware(app) {
      app.use('*', async (c, next) => {
        if (stagedMiddleware.length === 0) {
          await next();
          return;
        }
        const rank = orderRankMap();
        const matching = [...stagedMiddleware]
          .filter(
            (stage) =>
              matchesPrefix(stage.path, c.req.path) &&
              // Catch-all prefixes must never intercept the auth/plugin control plane.
              !isProtectedControlPlanePath(
                c.req.path,
                isOwnPluginPath(stage.path, stage.pluginId) ? stage.pluginId : '',
              ),
          )
          .sort((a, b) => (rank.get(a.pluginId) ?? 0) - (rank.get(b.pluginId) ?? 0));
        if (matching.length === 0) {
          await next();
          return;
        }
        let idx = 0;
        // A middleware may short-circuit by returning a Response (Hono contract).
        const run = async (): Promise<Response | undefined> => {
          const stage = matching[idx++];
          if (!stage) {
            await next();
            return undefined;
          }
          const forward = async (): Promise<void> => {
            const downstream = await run();
            if (downstream !== undefined) c.res = downstream;
          };
          return (await stage.middleware(c, forward)) ?? undefined;
        };
        return await run();
      });
    },
  };
}

/** Convenience alias used by `server.ts` and tests. */
export type { PluginSnapshot };
