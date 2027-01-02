#!/usr/bin/env bun
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type CoordHost,
  type CoordService,
  createSessionSurface,
  formatHostBudget,
  type McpBridge,
  type SessionSurface,
  startCoordHost,
  startMcpBridge,
} from '@dirijen/coordination';
import { defineExecAdapter } from '@dirijen/exec';
import { CODE_TRUST_FILE, createApprovalPins, releaseMemory, shutdownSignals } from '@dirijen/platform';
import { APP_VERSION, CONTRACT_VERSION, type EnvRecord } from '@dirijen/platform/config';
/**
 * `dirijen-web` — the Dirijen web server.
 *
 * Three jobs, in the order the PRD gives them (ch. 9 §9.2):
 *
 *   1. host ONE core instance (`createDirijen`);
 *   2. expose it over HTTP + SSE, guarded by access + rotating refresh tokens (`src/server/wire.ts`);
 *   3. serve the chat UI from `public/`.
 *
 * Auth is fail-closed by default on EVERY bind (including `127.0.0.1` so
 * reverse-proxy / tunnel deployments cannot expose sessions unauthenticated):
 *
 *   DIRIJEN_WEB_PASSWORD=… bun server.ts
 *   bun server.ts --host 0.0.0.0 --port 9000 --password-file ./secret --trust-proxy
 *   bun server.ts --no-auth                 # explicit opt-out for local loopback dev only
 */
import { type Dirijen, errorMessage } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { createAuthService } from './src/server/auth.ts';
import { createIntegrationRegistry } from './src/server/builtin-tools.ts';
import { MetadataCache } from './src/server/caches.ts';
import type { LegacyBuiltinCleanupLogEntry } from './src/server/cleanup/legacy-builtin-cleanup-policy.ts';
import { createClientState } from './src/server/client-state.ts';
import { createLocalCodeTrust, hostOwnedRoots } from './src/server/code-trust.ts';
import { approveStartupWorktreeConfig } from './src/server/coordination/startup-worktree-approval.ts';
import { createGitPanelReader } from './src/server/git/git-panel.ts';
import { resolveHarnessProviders } from './src/server/harness-registry.ts';
import { defaultHarnessSources } from './src/server/harnesses/discovery.ts';
import { type AdapterHarnessManager, createAdapterHarnessManager } from './src/server/harnesses/manager.ts';
import { createDefaultHttpServerAdapter } from './src/server/http-server.ts';
import { runLegacyBuiltinCleanup } from './src/server/legacy-builtin-cleanup.ts';
import { LogBuffer, tapStderrLogs } from './src/server/log-buffer.ts';
import { createNodeModuleResolver } from './src/server/module-resolver.ts';
import { closeOwnedResources, type OwnedCloseStep } from './src/server/owned-close.ts';
import { createAgentGate } from './src/server/plugins/agent-gate.ts';
import { createPluginAutoModeStore, PLUGIN_AUTO_MODES_FILE } from './src/server/plugins/auto-modes.ts';
import { defaultPluginSources } from './src/server/plugins/discovery.ts';
import {
  DIRIJEN_STATE_DIR_NAME,
  type HostResourceOptions,
  resolveHostResources,
} from './src/server/plugins/host-resources.ts';
import { createPluginManager, type PluginManager } from './src/server/plugins/manager.ts';
import {
  createPromptRequestCoordinator,
  createSqlitePromptRequestStore,
} from './src/server/prompt-requests.ts';
import { createCoordinationRoutesModule } from './src/server/routes/coordination.ts';
import { createNativeSearchCache } from './src/server/routes/native-session-search.ts';
import { createPluginRoutesModule } from './src/server/routes/plugins.ts';
import {
  argValue,
  loadCliEnvFiles as loadCliEnvFilesWith,
  resolveCliStartOptions as resolveCliStartOptionsWith,
} from './src/server/server-cli.ts';
import { attachCoordinationBridge } from './src/server/server-coordination-bridge.ts';
import { resolveStartConfig } from './src/server/server-start-config.ts';
import type { Running, ServerPathPort, StartOptions } from './src/server/server-types.ts';
import { installShutdownHandlers, processShutdownPort } from './src/server/shutdown.ts';
import { OPENUI_SKILL_NAME } from './src/server/state/openui-config.ts';
import { openWebDatabase } from './src/server/state/sqlite-db.ts';
import type { StaticFetchOptions } from './src/server/static.ts';
import { createFetchWire } from './src/server/wire.ts';

export { runLegacyBuiltinCleanup } from './src/server/legacy-builtin-cleanup.ts';
export type { Running, StartOptions };

const HERE = dirname(fileURLToPath(import.meta.url));
/** After listening, once loading garbage has settled. */
const MEMORY_TRIM_DELAY_MS = 1_000;
const SERVER_PATHS: ServerPathPort = {
  resolve: (...parts) => resolve(...parts),
};

/**
 * Load `.env` files without overwriting variables already set in `process.env`.
 * Only invoked by the CLI entrypoint so programmatic / test calls to
 * `startServer()` remain isolated from host `.env`.
 */
export function loadCliEnvFiles(explicitEnvFile?: string): void {
  loadCliEnvFilesWith(explicitEnvFile, { webRoot: HERE, paths: SERVER_PATHS });
}

export function resolveCliStartOptions(
  argv: string[],
  env: EnvRecord = process.env,
  cwd: string = process.cwd(),
): StartOptions {
  return resolveCliStartOptionsWith(argv, { webRoot: HERE, paths: SERVER_PATHS }, env, cwd);
}

export async function startServer(opts: StartOptions = {}): Promise<Running> {
  const {
    env,
    envConfig,
    applyEnvOptions,
    fs,
    now,
    host,
    port,
    cwd,
    homeDir,
    stateDir,
    legacyStateRoots,
    attentionTimeoutMs,
    pluginHookTimeoutMs,
    isLoopback,
    explicitNoAuth,
    trustProxy,
    safeMode,
    rawPassword,
  } = await resolveStartConfig(opts, SERVER_PATHS);

  const logBuffer = opts.logBuffer ?? new LogBuffer({ now });
  const detachLogTap =
    opts.tapStderr === true
      ? tapStderrLogs(logBuffer, {
          ...(opts.stderr !== undefined ? { stderr: opts.stderr } : {}),
          now,
        })
      : () => {};

  let webDb: Awaited<ReturnType<typeof openWebDatabase>> | null = null;
  let dirijen: Dirijen | null = null;
  let clientState: Awaited<ReturnType<typeof createClientState>> | null = null;
  let auth: Awaited<ReturnType<typeof createAuthService>> | null = null;
  let pluginManager: PluginManager | null = null;
  let harnessManager: AdapterHarnessManager | null = null;
  let coordService: CoordService | null = null;
  let coordHost: CoordHost | null = null;
  let mcpBridge: McpBridge | null = null;
  let sessionSurface: SessionSurface | null = null;
  let activeWire: ReturnType<typeof createFetchWire> | null = null;
  let activeServerHandle: { close(): Promise<void> } | null = null;
  const mcpAvailability = new Map<string, boolean>();
  let unsubscribeCoordJournal: (() => void) | null = null;

  try {
    webDb = await openWebDatabase(stateDir);
    auth = await createAuthService({
      enabled: !explicitNoAuth,
      ...(rawPassword !== undefined ? { password: rawPassword } : {}),
      stateDir,
      webDb,
      trustProxy,
      ...(applyEnvOptions ? envConfig.auth : {}),
      ...(opts.auth ?? {}),
    });

    const hostResourceOptions: HostResourceOptions = {
      ...(opts.hostResources ?? {}),
      ...(opts.hostResources?.env === undefined ? { env } : {}),
      ...(opts.builtinPluginsDir !== undefined ? { pluginsDir: opts.builtinPluginsDir } : {}),
      ...(opts.builtinAdapterDirs !== undefined ? { adapterDirs: opts.builtinAdapterDirs } : {}),
    };
    const hostResources = await resolveHostResources(hostResourceOptions, fs);
    const trustStorePath = join(homeDir, DIRIJEN_STATE_DIR_NAME, CODE_TRUST_FILE);
    const approvals = createApprovalPins({ storePath: trustStorePath, fs });
    const trust =
      opts.codeTrust ??
      (await createLocalCodeTrust({
        trustedRoots: await hostOwnedRoots(
          homeDir,
          {
            ...hostResourceOptions,
            ...(opts.builtinAdapterDirs !== undefined ? { adapterDirs: opts.builtinAdapterDirs } : {}),
          },
          fs,
        ),
        storePath: trustStorePath,
        approve: opts.trustLocalCode === true,
        fs,
      }));
    const integrations =
      opts.integrations ?? createIntegrationRegistry({ hostResources: hostResourceOptions, env, fs, now });
    const metadataCache = opts.metadataCache ?? new MetadataCache({ now });
    const nativeSearchCache = opts.nativeSearchCache ?? createNativeSearchCache(undefined, { now });
    const promptRequests = createPromptRequestCoordinator(createSqlitePromptRequestStore(webDb.db), { now });
    const gitReader = opts.git ?? createGitPanelReader({ fs, now });
    const moduleResolver = opts.moduleResolver ?? createNodeModuleResolver();
    const startedAt = now();
    const configuredPluginDirs =
      opts.pluginDirs ?? (applyEnvOptions ? envConfig.pluginDirs.map((dir) => resolve(cwd, dir)) : []);
    const basePluginSources =
      opts.pluginSources ??
      defaultPluginSources(cwd, homeDir, configuredPluginDirs, hostResources.pluginsDir ?? undefined);
    // Legacy `.ansambel` roots are read-only discovery fallbacks; writers stay canonical.
    const pluginSources =
      opts.pluginSources !== undefined
        ? opts.pluginSources
        : [
            ...basePluginSources,
            ...legacyStateRoots.map((root) => ({ type: 'user' as const, dir: join(root, 'plugins') })),
          ];

    // Explicitly supplied wrappers/providers still win: an embedding host passes
    // CONSTRUCTED adapters, not a discovery root. Everything else — including
    // workspace and installed wrapper packages — arrives through discovery, which
    // is why no `@dirijen/adapter-*` is imported statically here.
    const configuredProviders = opts.providers;
    const wrappers = opts.wrappers
      ? { adapters: opts.wrappers.adapters ?? [], adapterSpecs: opts.wrappers.adapterSpecs ?? [] }
      : await resolveHarnessProviders(configuredProviders ?? []);
    const specs = [...wrappers.adapterSpecs, ...(opts.adapterSpecs ?? [])].map((spec) =>
      defineExecAdapter(spec),
    );
    // ONE hook pipeline, shared by the harness and plugin control planes, so a
    // plugin can veto an adapter install exactly like it vetoes a plugin one.
    const hooks = createServerHookPipeline();

    dirijen = await createDirijen({
      stateDir,
      // A human is watching a browser: unanswered attention should wait, not
      // silently resolve; per-adapter structured attention capability still governs.
      interactive: true,
      onNoAnswer: 'deny',
      strict: true,
      adapters: [...wrappers.adapters, ...specs],
      // A long-lived host, so it is the one to clean an older database.
      transcriptCleanup: true,
      ...(opts.historyLimit !== undefined
        ? { historyLimit: opts.historyLimit, retain: opts.historyLimit }
        : {}),
      launchOverrides: (sessionId, session) => {
        const core = coordService?.launchOverrideForSession(sessionId);
        const plugins = pluginManager?.agentSessions;
        if (plugins === undefined || session === undefined) return core;
        const env = plugins.env({ sessionId, adapterId: session.adapterId, cwd: session.cwd }, core?.env);
        return { ...core, env };
      },
      sessionMcpServers: (session, adapter) => {
        mcpAvailability.set(session.adapterId, adapter.capabilities.mcp === true);
        const core = sessionSurface?.mcpServers(session, adapter);
        const plugins = pluginManager?.agentSessions;
        if (plugins === undefined || adapter.capabilities.mcp !== true) return core;
        const composed = plugins.mcpServers(
          { sessionId: session.id, adapterId: session.adapterId, cwd: session.cwd },
          core,
        );
        return composed.length === 0 ? core : composed;
      },
      sessionSkillPreload: (session) => sessionSurface?.skillPreload(session),
      // Plugin launch/prompt policy runs here so coordinated spawns and wakes pass it too.
      agentGate: createAgentGate(hooks),
      onSessionClosed: (sessionId) => {
        mcpBridge?.revokeSession(sessionId);
        pluginManager?.pruneSessionState(sessionId);
        pluginManager?.agentToolDispatcher.grantStore.clearSession(sessionId);
        pluginManager?.agentToolDispatcher.autoModes?.resetIndex(sessionId);
      },
    });

    clientState = await createClientState(stateDir, undefined, webDb, { fs, now });

    const configuredAdapters = opts.adapters ?? (applyEnvOptions ? [...envConfig.adapters] : []);
    const configuredAdapterDirs =
      opts.adapterDirs ?? (applyEnvOptions ? envConfig.adapterDirs.map((dir) => resolve(cwd, dir)) : []);
    const configuredNoDefaultAdapters =
      opts.noDefaultAdapters ?? (applyEnvOptions ? envConfig.noDefaultAdapters : false);
    const baseHarnessSources =
      opts.harnessSources ??
      defaultHarnessSources({
        cwd,
        home: homeDir,
        cliSpecs: configuredAdapters,
        cliDirs: configuredAdapterDirs,
      });
    const harnessSources =
      opts.harnessSources !== undefined
        ? opts.harnessSources
        : [
            ...baseHarnessSources,
            ...legacyStateRoots.map((root) => ({ type: 'user' as const, dir: join(root, 'adapters') })),
          ];
    // An embedding host that supplies `wrappers` has already decided its adapter
    // set. Discovery on top of that registers harnesses it never asked for, and
    // the UI then offers one of them as the default — which is how a test that
    // boots a fixture harness ended up driving a real, quota-limited CLI.
    harnessManager =
      opts.wrappers === undefined
        ? await createAdapterHarnessManager({
            dirijen,
            db: webDb.db,
            sources: harnessSources,
            trust,
            cwd,
            fs,
            moduleResolver,
            now,
            builtinAdapterDirs: opts.builtinAdapterDirs ?? hostResources.adapterDirs,
            ...(configuredNoDefaultAdapters ? { noDefaultAdapters: configuredNoDefaultAdapters } : {}),
            logBuffer,
            hooks,
            onAdaptersChanged: (adapterId) => {
              if (adapterId !== undefined) {
                metadataCache.invalidateAdapter(adapterId);
                nativeSearchCache.invalidateAdapter(adapterId);
              } else {
                metadataCache.clear();
                nativeSearchCache.clear();
              }
              if (dirijen !== null) {
                void dirijen.adapters
                  .list()
                  .then((list) => {
                    mcpAvailability.clear();
                    for (const adapter of list) {
                      mcpAvailability.set(adapter.id, adapter.capabilities.mcp === true);
                    }
                  })
                  .catch(() => undefined);
              }
            },
          })
        : null;
    await harnessManager?.start();

    const serverVersion = APP_VERSION;
    const registeredAdapters = await dirijen.adapters.list();
    for (const adapter of registeredAdapters) {
      mcpAvailability.set(adapter.id, adapter.capabilities.mcp === true);
    }

    // Pinned at startup, before any agent of this host can rewrite it.
    if (opts.trustLocalCode === true) {
      await approveStartupWorktreeConfig(cwd, approvals, (level, message) => {
        logBuffer.push({ source: 'web', level, message });
        if (!opts.quiet) process.stdout.write(`  ${message}\n`);
      });
    }

    const coordination = await attachCoordinationBridge({
      db: webDb.db,
      dirijen,
      stateDir,
      hooks,
      clientState,
      approvals,
      integrationHooks: opts.skipIntegrationHooks !== true,
      deferReconcile: true,
      publish: (type, data) => pluginManager?.events.publish('coordination', type, data),
    });
    const activeCoordService = coordination.service;
    coordService = activeCoordService;
    unsubscribeCoordJournal = coordination.unsubscribe;

    pluginManager = await createPluginManager({
      db: webDb.db,
      dirijen,
      clientState,
      auth,
      logBuffer,
      version: serverVersion,
      startedAt,
      cwd,
      defaultAttentionTimeoutMs: attentionTimeoutMs,
      sources: pluginSources,
      safeMode,
      trust,
      pluginHookTimeoutMs,
      recipeRegistry: activeCoordService.recipes,
      autoModes: await createPluginAutoModeStore(join(stateDir, PLUGIN_AUTO_MODES_FILE)),
      harnessProviders: registeredAdapters.map((a) => ({
        id: a.id,
        displayName: a.name,
        ...(a.description ? { description: a.description } : {}),
      })),
      hooks,
      ...(harnessManager === null ? {} : { harnesses: harnessManager }),
    });

    // Per-session MCP attachment: loopback bridge + memory-only surface. Tokens
    // live only in host memory and the session's ephemeral launch spec; skill
    // preload is injected by the runtime without persisting rendered text.
    mcpBridge = await startMcpBridge({
      service: activeCoordService,
      pluginDispatch: pluginManager.agentToolDispatcher,
      resolveSessionCwd: async (sessionId) => {
        if (dirijen === null) return undefined;
        try {
          return (await dirijen.sessions.get(sessionId)).cwd;
        } catch {
          return undefined;
        }
      },
      resolveSessionWorkspaceId: async (sessionId) => {
        if (dirijen === null || clientState === null) return undefined;
        try {
          const session = await dirijen.sessions.get(sessionId);
          return clientState.decorateSession(session).workspaceId;
        } catch {
          return undefined;
        }
      },
      disabledSkills: () => (clientState?.getOpenUiConfig().enabled ? [] : [OPENUI_SKILL_NAME]),
      onError: (message) => {
        logBuffer.push({ source: 'web', level: 'warn', message: `mcp bridge: ${message}` });
      },
    });
    sessionSurface = createSessionSurface({
      bridge: mcpBridge,
      stateDir,
      env,
      service: activeCoordService,
      disabledSkills: () => (clientState?.getOpenUiConfig().enabled ? [] : [OPENUI_SKILL_NAME]),
      mcpAvailable: (session) => mcpAvailability.get(session.adapterId) ?? false,
    });

    const wire = createFetchWire({
      dirijen,
      clientState,
      logBuffer,
      auth,
      webRoot: opts.webRoot ?? join(HERE, 'public'),
      cwd,
      version: serverVersion,
      startedAt,
      attentionTimeoutMs,
      hooks: pluginManager.hooks,
      pluginManager,
      coordination: activeCoordService,
      ...(harnessManager === null ? {} : { harnesses: harnessManager }),
      fs,
      integrations,
      git: gitReader,
      metadataCache,
      nativeSearchCache,
      promptRequests,
      now,
      onSessionTeardown: (sessionId) => {
        mcpBridge?.revokeSession(sessionId);
        pluginManager?.pruneSessionState(sessionId);
        pluginManager?.agentToolDispatcher.grantStore.clearSession(sessionId);
        pluginManager?.agentToolDispatcher.autoModes?.resetIndex(sessionId);
      },
      onStreamItem: (item) => {
        const grants = pluginManager?.agentToolDispatcher.grantStore;
        if (grants === undefined) return;
        if (item.stream === 'runtime') {
          const sessionId = item.sessionId;
          if (sessionId === null) return;
          if (item.event.type === 'prompt.submitted') {
            const requestId = item.event.clientRequestId;
            if (requestId !== undefined) grants.promoteQueuedTurn(sessionId, requestId);
            else if (!grants.hasActiveTurn(sessionId)) grants.promoteQueuedTurn(sessionId);
          } else if (
            item.event.type === 'session.state' &&
            (item.event.state === 'idle' ||
              item.event.state === 'cancelled' ||
              item.event.state === 'errored' ||
              item.event.state === 'unknown' ||
              item.event.state === 'blocked')
          ) {
            // Failed, interrupted, and aborted turns settle via runtime state,
            // not an agent `turn.completed` event.
            grants.clearTurn(sessionId);
          }
          return;
        }
        if (item.stream !== 'agent') return;
        if (item.event.type === 'turn.completed') {
          grants.clearTurn(item.sessionId);
        } else if (item.event.type === 'compaction' && item.event.status === 'completed') {
          grants.clearSessionPins(item.sessionId);
          pluginManager?.agentToolDispatcher.autoModes?.resetIndex(item.sessionId);
        }
      },
      staticOptions: opts.staticOptions ?? {
        fs,
        bun: (globalThis as { Bun?: StaticFetchOptions['bun'] }).Bun ?? null,
      },
      extraModules: [
        createPluginRoutesModule(pluginManager),
        createCoordinationRoutesModule(activeCoordService, pluginManager.hooks),
        ...(opts.extraModules ?? []),
      ],
    });
    activeWire = wire;

    const httpServer = opts.httpServer ?? createDefaultHttpServerAdapter();
    const serverHandle = await httpServer.listen({ host, port }, (req, conn) =>
      wire.fetch(req, { remoteAddress: conn.remoteAddress, encrypted: conn.encrypted }),
    );
    activeServerHandle = serverHandle;
    const actualPort = serverHandle.port;
    const url = serverHandle.url;

    coordHost = await startCoordHost({
      service: activeCoordService,
      stateDir,
      mode: 'web',
      webUrl: url,
      cwd,
    });
    // Only the host that won the lock may change limits, and only then reconcile, so a
    // conflicting web host never marks a live daemon's active participants failed.
    if (opts.runBudget !== undefined) activeCoordService.budgets.setHostDefault(opts.runBudget);
    await coordination.finalize();
    const budgetLine = formatHostBudget(activeCoordService.budgets.hostDefault());
    if (budgetLine !== null) logBuffer.push({ source: 'web', level: 'info', message: budgetLine });

    logBuffer.push({
      source: 'web',
      level: 'info',
      message: `dirijen web listening on ${url}`,
      data: {
        host,
        port: actualPort,
        stateDir,
        authEnabled: auth.enabled,
        adapters: specs.length + wrappers.adapters.length,
      },
    });

    if (!opts.quiet) {
      const authLine = auth.enabled
        ? `  auth enabled · JWT access (${auth.accessTtlSeconds}s) + rotating refresh (${Math.round(auth.refreshTtlSeconds / 86400)}d)`
        : '  NO AUTH (loopback dev only)';
      const tlsLine =
        !isLoopback && !auth.trustProxy
          ? '  warning: non-loopback plain HTTP — terminate HTTPS in front and pass --trust-proxy for internet use'
          : undefined;
      process.stdout.write(
        [
          '',
          `  dirijen web  ${url}`,
          `  contract ${CONTRACT_VERSION} · state ${stateDir}`,
          authLine,
          ...(tlsLine ? [tlsLine] : []),
          ...(budgetLine !== null ? [`  ${budgetLine}`] : []),
          '',
          '  adapters are probed on demand — run `dirijen adapters` to see what is installed',
          '',
        ].join('\n'),
      );
    }

    // Safe, idempotent upgrade cleanup: remove only verified Dirijen-owned
    // legacy global skill/MCP copies; user-modified/unrelated entries stay.
    const cleanupOptions = {
      fs,
      env,
      homeDir,
      cwd,
      ...(hostResources.skillsDir !== null ? { canonicalSkillsDir: hostResources.skillsDir } : {}),
      onLog: (entry: LegacyBuiltinCleanupLogEntry) => {
        logBuffer.push({
          source: 'web',
          level: entry.level,
          message: entry.message,
          ...(entry.data !== undefined ? { data: entry.data } : {}),
        });
      },
    };
    const cleanupFailed = (error: unknown): void => {
      logBuffer.push({
        source: 'web',
        level: 'warn',
        message: `legacy builtin cleanup failed: ${errorMessage(error)}`,
      });
    };
    // Skill files first, so no session can start with a stale copy.
    await runLegacyBuiltinCleanup(cleanupOptions).catch(cleanupFailed);
    // Asking the adapters runs their CLIs, which takes hundreds of
    // milliseconds, so that part runs once the server is already answering.
    const legacyCleanup = runLegacyBuiltinCleanup({ ...cleanupOptions, adapters: dirijen.adapters }).then(
      () => undefined,
      cleanupFailed,
    );
    // Start-up garbage is not needed again: hand the memory back once.
    let trimMemory: ReturnType<typeof setTimeout> | undefined;
    const startupDone = legacyCleanup.then(() => {
      trimMemory = setTimeout(() => {
        releaseMemory();
      }, MEMORY_TRIM_DELAY_MS);
      trimMemory.unref();
    });

    let closing: Promise<void> | null = null;
    const close = (): Promise<void> => {
      closing ??= closeOwnedResources([
        { name: 'log tap', close: () => detachLogTap() },
        { name: 'coordination journal', close: () => unsubscribeCoordJournal?.() },
        // Refuse new work before underlying session/plugin/database owners drain.
        { name: 'HTTP transport', close: () => serverHandle.close() },
        { name: 'MCP bridge', close: () => mcpBridge?.close() },
        { name: 'coordination host', close: () => coordHost?.close() },
        { name: 'coordination service', close: () => coordService?.close() },
        { name: 'wire', close: () => wire.dispose() },
        { name: 'legacy cleanup', close: () => startupDone.then(() => clearTimeout(trimMemory)) },
        { name: 'plugins', close: () => pluginManager?.manager.shutdown() },
        { name: 'harnesses', close: () => harnessManager?.dispose() },
        { name: 'runtime', close: () => dirijen?.close() },
        { name: 'client state', close: () => clientState?.close() },
        { name: 'auth', close: () => auth?.close() },
        { name: 'database', close: () => webDb?.close() },
      ] satisfies OwnedCloseStep[]);
      return closing;
    };

    return {
      url,
      port: actualPort,
      host,
      dirijen,
      plugins: pluginManager,
      harnesses: harnessManager,
      integrations,
      close,
    };
  } catch (error) {
    await closeOwnedResources(
      [
        { name: 'log tap', close: () => detachLogTap() },
        { name: 'coordination journal', close: () => unsubscribeCoordJournal?.() },
        { name: 'HTTP transport', close: () => activeServerHandle?.close() },
        { name: 'MCP bridge', close: () => mcpBridge?.close() },
        { name: 'coordination host', close: () => coordHost?.close() },
        { name: 'coordination service', close: () => coordService?.close() },
        { name: 'wire', close: () => activeWire?.dispose() },
        { name: 'plugins', close: () => pluginManager?.manager.shutdown() },
        { name: 'harnesses', close: () => harnessManager?.dispose() },
        { name: 'runtime', close: () => dirijen?.close() },
        { name: 'client state', close: () => clientState?.close() },
        { name: 'auth', close: () => auth?.close() },
        { name: 'database', close: () => webDb?.close() },
      ],
      { firstError: error, label: 'server startup cleanup' },
    );
    throw error;
  }
}

// --- CLI --------------------------------------------------------------------

async function main(argv: string[]): Promise<void> {
  loadCliEnvFiles(argValue(argv, '--env-file'));
  // The CLI entry is the sole place allowed to opt in to the process-wide
  // stderr tap; embedded/programmatic `startServer` callers stay isolated.
  const running = await startServer({ ...resolveCliStartOptions(argv), tapStderr: true });

  installShutdownHandlers(
    shutdownSignals(),
    processShutdownPort(() => running.close()),
  );
}

// Run only when executed directly (`bun server.ts`), not when imported by a test.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`\n  ${errorMessage(error)}\n\n`);
    process.exit(1);
  });
}
