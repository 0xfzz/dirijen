/**
 * Builds the capability-gated `PluginServerContext` each plugin receives.
 *
 * Every facade is read-only or capability-checked at call time; registrations
 * are idempotently disposed on both normal stop and failed/timed-out rollback.
 */

import type { RecipeRegistry } from '@dirijen/coordination';
import type { Dirijen } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type { CatalogCostTier, PluginCapability } from '@dirijen/web-sdk';
import { registerPromptReferenceKind } from '@dirijen/web-sdk';
import type {
  AgentToolGuideMetadata,
  AgentToolHandlerContext,
  AgentToolRegistry,
  PluginAgentToolSpec,
  PluginAgentToolsAccess,
  PluginFilesService,
  PluginGitService,
  PluginHarnessProvider,
  PluginHostPorts,
  PluginLifecycleManager,
  PluginRecipeProvider,
  PluginRecipesAccess,
  PluginScopedLogger,
  PluginServerContext,
  PluginTranscriptMarkdown,
  PluginWireServices,
  ServerHookPipeline,
  SqlDatabase,
} from '@dirijen/web-sdk/server';
import {
  assertPluginCapability,
  HookVetoError,
  HttpError,
  isProtectedApiPath,
  runBefore,
} from '@dirijen/web-sdk/server';
import type { AuthService } from '../../auth.ts';
import type { ClientState } from '../../client-state.ts';
import * as filesService from '../../files/files.ts';
import * as gitService from '../../git/git-panel.ts';
import type { AdapterHarnessManager } from '../../harnesses/manager.ts';
import type { LogBuffer } from '../../log-buffer.ts';
import { registerBlockFormatter, toMarkdown } from '../../transcript-markdown.ts';
import type { AgentSessionRegistry } from '../agent-session.ts';
import { gateCoordinationDrive } from '../coordination-drive-gate.ts';
import type { PluginEventBus } from '../events.ts';
import { createCapabilityGatedHostPorts } from '../host-port-gate.ts';
import { createPluginAuthService, createPluginClientState } from '../readonly-ports.ts';
import { createPluginScopedDb } from '../scoped-db.ts';
import type { PluginMiddlewareStage, PluginRouteMountStage } from './contracts.ts';
import { createPluginRouteStage, isOwnPluginPath, normalizePrefix } from './route-staging.ts';

export interface PluginContextRuntime {
  readonly db: SqlDatabase;
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly auth: AuthService;
  readonly logBuffer: LogBuffer;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  readonly defaultAttentionTimeoutMs: number;
  readonly hostPortsFor: (pluginId: string) => PluginHostPorts;
  readonly hooks: ServerHookPipeline;
  readonly pluginEvents: PluginEventBus;
  readonly harnesses: AdapterHarnessManager | undefined;
  readonly providers: PluginHarnessProvider[];
  readonly getManager: () => PluginLifecycleManager;
  readonly assertActivationOpen: (pluginId: string) => void;
  readonly registerCleanup: (pluginId: string, dispose: () => void) => () => void;
  readonly stagedRoutes: PluginRouteMountStage[];
  readonly stagedMiddleware: PluginMiddlewareStage[];
  readonly agentToolsRegistry: AgentToolRegistry;
  readonly agentSessions: AgentSessionRegistry;
  readonly recipeRegistry?: RecipeRegistry;
}

export function createPluginContextFactory(
  runtime: PluginContextRuntime,
): (pluginId: string) => PluginServerContext {
  // Plugins only ever see these read-only facades, never the mutable services.
  const pluginClientState = createPluginClientState(runtime.clientState);
  const pluginAuth = createPluginAuthService(runtime.auth);

  // One source for the plugin-visible facades; `wire` and the top-level
  // `PluginServerContext` aliases derive from it until the SDK narrows the
  // duplicate contract.
  const pluginFacades = {
    dirijen: runtime.dirijen,
    clientState: pluginClientState,
    auth: pluginAuth,
    logBuffer: runtime.logBuffer,
  } as const;
  const wire: PluginWireServices = {
    ...pluginFacades,
    version: runtime.version,
    startedAt: runtime.startedAt,
    cwd: runtime.cwd,
    defaultAttentionTimeoutMs: runtime.defaultAttentionTimeoutMs,
    defaultTurnTimeoutMs: runtime.defaultAttentionTimeoutMs,
  };

  return (pluginId: string): PluginServerContext => {
    const assertCap = (cap: PluginCapability, action: string): void => {
      const granted = runtime.getManager().get(pluginId).grantedCaps;
      assertPluginCapability(pluginId, granted, cap, action);
    };

    const registerCleanup = (dispose: () => void): (() => void) => runtime.registerCleanup(pluginId, dispose);
    const activationGeneration = runtime.agentToolsRegistry.currentGeneration(pluginId) ?? 0;

    const registerAgentTool = <TArgs = unknown, TResult = unknown>(
      spec: PluginAgentToolSpec,
      handler: (args: TArgs, context: AgentToolHandlerContext) => TResult | Promise<TResult>,
    ): (() => void) => {
      runtime.assertActivationOpen(pluginId);
      assertCap('agent:tools', `register agent tool '${spec.name}'`);
      const dispose = runtime.agentToolsRegistry.registerTool(
        pluginId,
        activationGeneration,
        spec,
        (args, context) => handler(args as TArgs, context),
      );
      return registerCleanup(dispose);
    };

    const registerAgentGuide = (markdown: string, metadata?: AgentToolGuideMetadata): (() => void) => {
      runtime.assertActivationOpen(pluginId);
      assertCap('agent:tools', 'register an agent tool guide');
      const dispose = runtime.agentToolsRegistry.registerGuide(
        pluginId,
        activationGeneration,
        markdown,
        metadata,
      );
      return registerCleanup(dispose);
    };

    const pluginAgentTools: PluginAgentToolsAccess = {
      registerTool: registerAgentTool,
      registerGuide: registerAgentGuide,
    };

    const pluginRecipes: PluginRecipesAccess = {
      registerProvider(provider: PluginRecipeProvider) {
        runtime.assertActivationOpen(pluginId);
        const registry = runtime.recipeRegistry;
        if (registry === undefined) {
          throw new HttpError(
            503,
            'INVALID_STATE',
            'coordination recipe registry is unavailable in this host',
          );
        }
        const dispose = registry.registerProvider(provider);
        return registerCleanup(dispose);
      },
      async list(listOpts) {
        const registry = runtime.recipeRegistry;
        if (registry === undefined) return [];
        return registry.list(listOpts?.cwd).map((summary) => {
          const rawCost = summary.defaultMaxCostTier;
          const defaultMaxCostTier: CatalogCostTier | undefined =
            rawCost === 'free' || rawCost === 'economy' || rawCost === 'standard' || rawCost === 'frontier'
              ? rawCost
              : undefined;
          return {
            id: summary.id,
            name: summary.name,
            description: summary.description,
            source: summary.source,
            version: summary.version,
            phases: summary.phases,
            initialPhase: summary.initialPhase,
            skillName: summary.skillName,
            skillDigest: summary.skillDigest,
            viewerKind: summary.viewerKind,
            body: summary.body,
            references: [],
            ...(defaultMaxCostTier !== undefined ? { defaultMaxCostTier } : {}),
            editable: summary.editable,
          };
        });
      },
      async get(id, getOpts) {
        const registry = runtime.recipeRegistry;
        if (registry === undefined) return null;
        const definition = registry.get(id, getOpts?.cwd);
        if (definition === undefined) return null;
        const rawCost = definition.defaultMaxCostTier;
        const defaultMaxCostTier: CatalogCostTier | undefined =
          rawCost === 'free' || rawCost === 'economy' || rawCost === 'standard' || rawCost === 'frontier'
            ? rawCost
            : undefined;
        return {
          id: definition.id,
          name: definition.name,
          description: definition.description,
          source: definition.source,
          version: definition.version,
          phases: definition.phases,
          initialPhase: definition.initialPhase,
          skillName: definition.skillName,
          skillDigest: definition.skillDigest,
          viewerKind: definition.viewerKind,
          body: definition.body,
          references: definition.references.map((ref) => ({ path: ref.path, content: ref.content })),
          ...(definition.recipeData !== undefined ? { recipeData: definition.recipeData } : {}),
          ...(defaultMaxCostTier !== undefined ? { defaultMaxCostTier } : {}),
          editable: definition.editable,
        };
      },
    };

    const rawScopedDb = createPluginScopedDb(runtime.db, pluginId);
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
        runtime.logBuffer.push({ level: 'debug', source: logSource, message, ...(data ? { data } : {}) }),
      info: (message, data) =>
        runtime.logBuffer.push({ level: 'info', source: logSource, message, ...(data ? { data } : {}) }),
      warn: (message, data) =>
        runtime.logBuffer.push({ level: 'warn', source: logSource, message, ...(data ? { data } : {}) }),
      error: (message, data) =>
        runtime.logBuffer.push({ level: 'error', source: logSource, message, ...(data ? { data } : {}) }),
    });

    const pluginHooks: ServerHookPipeline = {
      use(name, handler, hookOpts) {
        runtime.assertActivationOpen(pluginId);
        if (!name.startsWith(`plugin.${pluginId}.`)) {
          assertCap('hooks:core', `register core hook '${name}'`);
        }
        const dispose = runtime.hooks.use(name, handler, {
          id: hookOpts?.id ?? `${pluginId}:${name}`,
          ...(hookOpts?.priority !== undefined ? { priority: hookOpts.priority } : {}),
          ...(hookOpts?.onError !== undefined ? { onError: hookOpts.onError } : {}),
        });
        return registerCleanup(dispose);
      },
      run: runtime.hooks.run.bind(runtime.hooks),
      names: runtime.hooks.names.bind(runtime.hooks),
      handlers: runtime.hooks.handlers.bind(runtime.hooks),
      size: runtime.hooks.size.bind(runtime.hooks),
    };

    return {
      ...pluginFacades,
      log: scopedLog,
      // The raw kernel `SqlDatabase` is a privileged handle: gate it behind
      // `db:own-tables` so an untrusted plugin cannot read or write host rows.
      // The scoped DB (KV/settings/migrations) remains available regardless.
      db: {
        get db() {
          assertCap('db:own-tables', 'access the kernel database handle');
          return runtime.db;
        },
        dbPath: null,
        owned: false,
      },
      scopedDb,
      wire,
      hooks: pluginHooks,
      harness: {
        get providers() {
          return [...runtime.providers];
        },
        listManaged: () => runtime.harnesses?.list() ?? Promise.resolve([]),
        getManaged: (id) =>
          runtime.harnesses ? runtime.harnesses.get(id).catch(() => null) : Promise.resolve(null),
        registerProvider(provider) {
          runtime.assertActivationOpen(pluginId);
          assertCap('harness:provider', 'register a harness provider');
          runtime.providers.push(provider);
          // The contribution is registered with CORE now (source `'plugin'`), and
          // the same disposer unregisters it on disable/reload/uninstall.
          let disposeHarness: (() => void) | undefined;
          try {
            disposeHarness = runtime.harnesses?.registerPluginProvider(pluginId, provider);
          } catch (error) {
            const idx = runtime.providers.indexOf(provider);
            if (idx >= 0) runtime.providers.splice(idx, 1);
            throw error;
          }
          const dispose = (): void => {
            const idx = runtime.providers.indexOf(provider);
            if (idx >= 0) runtime.providers.splice(idx, 1);
            disposeHarness?.();
          };
          return registerCleanup(dispose);
        },
      },
      events: {
        publish(type, data, eventOpts) {
          assertCap('events:publish', 'publish plugin SSE events');
          void runBefore(runtime.hooks, 'events.onPublish', {
            stream: 'plugin',
            pluginId,
            event: { type, data },
            sessionId: eventOpts?.sessionId ?? null,
          })
            .then((payload) => {
              const publishSessionId = payload.sessionId ?? eventOpts?.sessionId;
              runtime.pluginEvents.publish(
                pluginId,
                payload.event?.type ?? type,
                payload.event?.data !== undefined ? payload.event.data : data,
                ...(publishSessionId !== undefined ? [{ sessionId: publishSessionId }] : []),
              );
            })
            .catch((error) => {
              if (error instanceof HookVetoError) return;
              // A throwing third-party hook must not become an unhandled rejection.
              runtime.logBuffer.push({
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
            runtime.assertActivationOpen(pluginId);
            assertCap('display:translate', `register transcript markdown formatter '${type}'`);
            const dispose = registerBlockFormatter(type, formatter, {
              layer: runtime.getManager().get(pluginId).layer,
              priority: fmtOpts?.priority ?? 10,
              pluginId,
            });
            return registerCleanup(dispose);
          },
        }),
      },
      host: createCapabilityGatedHostPorts(runtime.hostPortsFor(pluginId), assertCap),
      promptReferences: {
        register(spec, registerOpts) {
          runtime.assertActivationOpen(pluginId);
          assertCap('composer:providers', `register prompt reference kind '${spec.kind}'`);
          const dispose = registerPromptReferenceKind(spec, {
            pluginId,
            layer: runtime.getManager().get(pluginId).layer,
            ...(registerOpts?.priority !== undefined ? { priority: registerOpts.priority } : {}),
          });
          return registerCleanup(dispose);
        },
      },
      agentTools: pluginAgentTools,
      agentSession: {
        register(contributor) {
          runtime.assertActivationOpen(pluginId);
          assertCap('agent:session', 'contribute to agent sessions');
          return registerCleanup(runtime.agentSessions.register(pluginId, contributor));
        },
      },
      recipes: pluginRecipes,
      coordinationDrive: gateCoordinationDrive(runtime.clientState.coordinationDrive, assertCap),
      routes: {
        mount(path, subApp) {
          runtime.assertActivationOpen(pluginId);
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
          if (isProtectedApiPath(normalized, pluginId)) {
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
          const stage = createPluginRouteStage(pluginId, normalized, isOverride, subApp);
          runtime.stagedRoutes.push(stage);
          registerCleanup(() => {
            const idx = runtime.stagedRoutes.indexOf(stage);
            if (idx >= 0) runtime.stagedRoutes.splice(idx, 1);
          });
        },
        use(path, middleware) {
          runtime.assertActivationOpen(pluginId);
          const normalized = normalizePrefix(path);
          if (isProtectedApiPath(normalized, pluginId)) {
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
          runtime.stagedMiddleware.push(stage);
          registerCleanup(() => {
            const idx = runtime.stagedMiddleware.indexOf(stage);
            if (idx >= 0) runtime.stagedMiddleware.splice(idx, 1);
          });
        },
      },
    } satisfies PluginServerContext;
  };
}
