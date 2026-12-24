#!/usr/bin/env bun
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
import { errorMessage } from '@dirijen/protocol';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT_VERSION, type Dirijen } from '@dirijen/protocol';
import {
  type CoordHost,
  type CoordHooksPort,
  type CoordService,
  createCoordService,
  startCoordHost,
} from '@dirijen/coordination';
import { createDirijen } from '@dirijen/runtime';
import type { AgentAdapter } from '@dirijen/protocol/adapter';
import { type AdapterSpec, defineExecAdapter } from '@dirijen/exec';
import { type AuthOptions, createAuthService } from './src/server/auth.ts';
import { createClientState } from './src/server/client-state.ts';
import { type HarnessProvider, resolveHarnessProviders } from './src/server/harness-registry.ts';
import { createDefaultHttpServerAdapter, type HttpServerAdapter } from './src/server/http-server.ts';
import { LogBuffer, tapStderrLogs } from './src/server/log-buffer.ts';
import { openWebDatabase } from './src/server/state/sqlite-db.ts';
import { createServerHookPipeline, type HookName, type ServerHookPipeline } from '@dirijen/web-sdk/server';
import { createFetchWire, type WireModule } from './src/server/wire.ts';
import { createPluginManager, type PluginManager } from './src/server/plugins/manager.ts';
import { defaultPluginSources, type PluginSource } from './src/server/plugins/discovery.ts';
import {
  type AdapterHarnessManager,
  createAdapterHarnessManager,
} from './src/server/harnesses/manager.ts';
import { defaultHarnessSources, type HarnessSource } from './src/server/harnesses/discovery.ts';
import { createCoordinationRoutesModule } from './src/server/routes/coordination.ts';
import { createPluginRoutesModule } from './src/server/routes/plugins.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface StartOptions {
  port?: number;
  host?: string;
  /** Working directory for default `.dirijen` state and project-local discovery; defaults to `process.cwd()`. */
  cwd?: string;
  /** Where core persists sessions, auth families, attachments, and the event log. Defaults to `<cwd>/.dirijen`. */
  stateDir?: string;
  /** Passphrase verified at `/api/auth/login` to issue access + refresh tokens. */
  password?: string;
  /** File path containing the passphrase (trailing newline stripped). */
  passwordFile?: string;
  /** Alias for `password` (e.g. from `--token` / `DIRIJEN_WEB_TOKEN`). */
  token?: string;
  /** Explicitly disable auth on loopback only (forbidden on non-loopback binds). */
  noAuth?: boolean;
  /** Trust `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-For` behind an HTTPS reverse proxy. */
  trustProxy?: boolean;
  /** Optional auth lifetime / rate-limit overrides. */
  auth?: Omit<AuthOptions, 'enabled' | 'password' | 'stateDir' | 'trustProxy'>;
  /** A turn that asks and is never answered must not hang forever. */
  turnTimeoutMs?: number;
  /** Bound the embedded runtime's retained event window (tests / constrained hosts). */
  historyLimit?: number;
  /** Silence the boot banner (the test wants clean output). */
  quiet?: boolean;
  /** Replace the discovered wrappers (an empty list runs with only `adapterSpecs`). */
  wrappers?: { adapters: AgentAdapter[]; adapterSpecs: AdapterSpec[] };
  /** Pluggable harness provider registry (used when `wrappers` is not supplied). */
  providers?: readonly HarnessProvider[];
  /**
   * `--adapter` specifiers: npm package names, directories, or single
   * `.ts`/`.mjs` module files. Same semantics as `@dirijen/cli`, so a harness
   * named here works in both clients.
   */
  adapters?: string[];
  /** `--adapter-dir` directories to scan for harness packages. */
  adapterDirs?: string[];
  /** `--no-default-adapters`: skip the builtin discovery scope for workspace/installed wrappers. */
  noDefaultAdapters?: boolean;
  /** Override harness discovery roots entirely (embedding / tests). */
  harnessSources?: readonly HarnessSource[];
  /** Additional Hono wire route modules mounted onto the API server. */
  extraModules?: readonly WireModule[];
  /** Override HTTP server adapter (defaults to `Bun.serve`). */
  httpServer?: HttpServerAdapter;
  /** `--safe-mode`: boot only `layer === 'builtin'` plugins (PRD §8.3). */
  safeMode?: boolean;
  /** Maximum time a plugin `onLoad`/`onStart` hook may run before quarantine. */
  pluginHookTimeoutMs?: number;
  /** Explicit CLI/config plugin directories (each a plugin root or a dir of plugin roots). */
  pluginDirs?: string[];
  /** Override the discovered plugin sources entirely (embedding / tests). */
  pluginSources?: readonly PluginSource[];
  /**
   * Extra typed specs, registered after the wrappers.
   *
   * This is also how the test stays deterministic: it passes the fixture harness
   * instead of requiring a real CLI and an API key.
   */
  adapterSpecs?: AdapterSpec[];
}

export interface Running {
  url: string;
  port: number;
  host: string;
  dirijen: Dirijen;
  /** The plugin manager, for tests and embedding (also reachable over HTTP). */
  plugins: PluginManager;
  /**
   * The harness control plane: discovery, install, hot enable/disable.
   *
   * `null` when the host supplied explicit `wrappers` — discovery would register
   * harnesses the host never asked for, so it does not run at all.
   */
  harnesses: AdapterHarnessManager | null;
  close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

async function resolvePasswordOption(opts: StartOptions): Promise<string | undefined> {
  const inline = opts.password ?? opts.token;
  if (inline !== undefined) return inline;
  if (opts.passwordFile !== undefined) {
    const raw = await nodeFileSystem.readFile(opts.passwordFile, 'utf8');
    return raw.replace(/\r?\n$/, '');
  }
  return undefined;
}

export async function startServer(opts: StartOptions = {}): Promise<Running> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8788;
  const cwd = resolve(opts.cwd ?? process.cwd());
  const configuredStateDir = opts.stateDir ?? envNonEmpty(process.env['DIRIJEN_STATE_DIR']);
  const homeDir = envNonEmpty(process.env['HOME']) ?? envNonEmpty(process.env['USERPROFILE']) ?? homedir();
  const stateDir =
    configuredStateDir !== undefined ? resolve(cwd, configuredStateDir) : join(homeDir, '.dirijen');
  const turnTimeoutMs =
    opts.turnTimeoutMs ?? Number(process.env['DIRIJEN_WEB_TURN_TIMEOUT_MS'] ?? 5 * 60 * 1000);
  const isLoopback = LOOPBACK.has(host);
  const explicitNoAuth = opts.noAuth === true;

  if (!isLoopback && explicitNoAuth) {
    throw new Error(
      `refusing to bind ${host} with --no-auth — pass --password <secret> or set DIRIJEN_WEB_PASSWORD. ` +
        'A non-loopback bind exposes every session on this machine.',
    );
  }

  const rawPassword = await resolvePasswordOption(opts);
  if (!explicitNoAuth && (rawPassword === undefined || rawPassword.trim() === '')) {
    throw new Error(
      `refusing to start on ${host} without authentication — set DIRIJEN_WEB_PASSWORD (or pass --password / --password-file). ` +
        'For local loopback development only, pass --no-auth.',
    );
  }

  const logBuffer = new LogBuffer();
  const detachLogTap = tapStderrLogs(logBuffer);

  let webDb: Awaited<ReturnType<typeof openWebDatabase>> | null = null;
  let dirijen: Dirijen | null = null;
  let clientState: Awaited<ReturnType<typeof createClientState>> | null = null;
  let auth: Awaited<ReturnType<typeof createAuthService>> | null = null;
  let pluginManager: PluginManager | null = null;
  let harnessManager: AdapterHarnessManager | null = null;
  let coordService: CoordService | null = null;
  let coordHost: CoordHost | null = null;
  let unsubscribeCoordJournal: (() => void) | null = null;

  try {
    webDb = await openWebDatabase(stateDir);
    auth = await createAuthService({
      enabled: !explicitNoAuth,
      ...(rawPassword !== undefined ? { password: rawPassword } : {}),
      stateDir,
      webDb,
      trustProxy: opts.trustProxy ?? false,
      ...(opts.auth ?? {}),
    });

    const hostPluginsDir = resolve(HERE, '..', '..', 'plugins');
    const pluginSources =
      opts.pluginSources ?? defaultPluginSources(cwd, homedir(), opts.pluginDirs ?? [], hostPluginsDir);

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
    dirijen = await createDirijen({
      stateDir,
      // A human is watching a browser: unanswered attention should wait, not
      // silently resolve; per-adapter structured attention capability still governs.
      interactive: true,
      onNoAnswer: 'deny',
      strict: true,
      adapters: [...wrappers.adapters, ...specs],
      ...(opts.historyLimit !== undefined
        ? { historyLimit: opts.historyLimit, retain: opts.historyLimit }
        : {}),
      launchOverrides: (sessionId) => coordService?.launchOverrideForSession(sessionId),
    });

    clientState = await createClientState(stateDir, undefined, webDb);

    // ONE hook pipeline, shared by the harness and plugin control planes, so a
    // plugin can veto an adapter install exactly like it vetoes a plugin one.
    const hooks = createServerHookPipeline();

    const harnessSources =
      opts.harnessSources ??
      defaultHarnessSources({
        cwd,
        home: homedir(),
        cliSpecs: opts.adapters ?? [],
        cliDirs: opts.adapterDirs ?? [],
      });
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
            cwd,
            ...(opts.noDefaultAdapters !== undefined
              ? { noDefaultAdapters: opts.noDefaultAdapters }
              : {}),
            logBuffer,
            hooks,
          })
        : null;
    await harnessManager?.start();

    const serverVersion = '0.1.0';
    const registeredAdapters = await dirijen.adapters.list();

    pluginManager = await createPluginManager({
      db: webDb.db,
      dirijen,
      clientState,
      auth,
      logBuffer,
      version: serverVersion,
      startedAt: Date.now(),
      cwd,
      defaultTurnTimeoutMs: turnTimeoutMs,
      sources: pluginSources,
      safeMode: opts.safeMode ?? false,
      ...(opts.pluginHookTimeoutMs !== undefined
        ? { pluginHookTimeoutMs: opts.pluginHookTimeoutMs }
        : {}),
      harnessProviders: registeredAdapters.map((a) => ({
        id: a.id,
        displayName: a.name,
        ...(a.description ? { description: a.description } : {}),
      })),
      hooks,
      ...(harnessManager === null ? {} : { harnesses: harnessManager }),
    });

    const runVetoableCoordHook = async (
      hookName: HookName,
      payload: Record<string, unknown>,
    ): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined> => {
      const hooks: ServerHookPipeline | undefined = pluginManager?.hooks;
      const res = await hooks?.run(hookName, payload);
      if (res && typeof res === 'object' && (res as { cancel?: boolean }).cancel === true) {
        return {
          cancel: true,
          ...(typeof (res as { reason?: string }).reason === 'string'
            ? { reason: (res as { reason?: string }).reason }
            : {}),
        };
      }
      return undefined;
    };

    const coordHooks: CoordHooksPort = {
      beforeSpawn: (payload) =>
        runVetoableCoordHook('coord.beforeSpawn', {
          input: payload.input,
          resolved: payload.resolved,
          rootId: payload.rootId,
        }),
      afterSpawn: async (payload) => {
        await pluginManager?.hooks.run('coord.afterSpawn', { participant: payload.participant });
      },
      beforeMessage: (payload) => runVetoableCoordHook('coord.beforeMessage', { input: payload.input }),
      afterMessage: async (payload) => {
        await pluginManager?.hooks.run('coord.afterMessage', { message: payload.message });
      },
      beforeIntegrate: (payload) =>
        runVetoableCoordHook('coord.beforeIntegrate', {
          participant: payload.participant,
          lease: payload.lease,
          strategy: payload.strategy,
        }),
      afterIntegrate: async (payload) => {
        await pluginManager?.hooks.run('coord.afterIntegrate', {
          participant: payload.participant,
          lease: payload.lease,
          strategy: payload.strategy,
          status: payload.status,
        });
      },
      onSettled: async (payload) => {
        await pluginManager?.hooks.run('coord.onSettled', {
          participant: payload.participant,
          source: payload.source,
        });
      },
      beforeCancel: (payload) =>
        runVetoableCoordHook('coord.beforeCancel', {
          participant: payload.participant,
          ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
          ...(payload.cascade !== undefined ? { cascade: payload.cascade } : {}),
        }),
      afterCancel: async (payload) => {
        await pluginManager?.hooks.run('coord.afterCancel', {
          participant: payload.participant,
          ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
        });
      },
      beforeEscalate: (payload) =>
        runVetoableCoordHook('coord.beforeEscalate', {
          participant: payload.participant,
          request: payload.request,
        }),
      beforeRunCreate: (payload) => runVetoableCoordHook('coord.beforeRunCreate', { input: payload.input }),
      afterRunCreate: async (payload) => {
        await pluginManager?.hooks.run('coord.afterRunCreate', { run: payload.run });
      },
      onRunClosed: async (payload) => {
        await pluginManager?.hooks.run('coord.onRunClosed', { run: payload.run });
      },
      beforeStateWrite: (payload) => runVetoableCoordHook('coord.beforeStateWrite', { ...payload }),
      afterStateWrite: async (payload) => {
        await pluginManager?.hooks.run('coord.afterStateWrite', { entry: payload.entry });
      },
      beforeStateDelete: (payload) => runVetoableCoordHook('coord.beforeStateDelete', { ...payload }),
      afterStateDelete: async (payload) => {
        await pluginManager?.hooks.run('coord.afterStateDelete', { ...payload });
      },
    };

    coordService = createCoordService({
      db: webDb.db,
      dirijen,
      stateDir,
      hooks: coordHooks,
    });
    clientState.setCoordinationService(coordService);
    await coordService.reconcileOnBoot();

    const ensureCoordinatedSessionVisible = async (
      sessionId: string,
      label?: string,
    ): Promise<void> => {
      if (!dirijen || !clientState) return;
      try {
        const session = await dirijen.sessions.get(sessionId);
        try {
          clientState.decorateSession(session);
          return;
        } catch {
          // Not registered in a web workspace yet.
        }
        let targetWorkspaceId: string | undefined;
        if (session.parentSessionId !== undefined && session.parentSessionId !== null) {
          try {
            const parent = await dirijen.sessions.get(session.parentSessionId);
            targetWorkspaceId = clientState.decorateSession(parent).workspaceId;
          } catch {
            // Fall back to default workspace below.
          }
        }
        if (targetWorkspaceId === undefined) {
          targetWorkspaceId = clientState.listWorkspaces()[0]?.id;
        }
        if (targetWorkspaceId === undefined) return;
        await clientState.onSessionCreated(session, targetWorkspaceId);
        if ((session.title === undefined || session.title.trim() === '') && label && label.trim() !== '') {
          await clientState.rename(session, label.trim());
        }
      } catch {
        // Best-effort registration; session may have been deleted.
      }
    };

    for (const p of coordService.store.listParticipants()) {
      if (p.sessionId !== null) {
        await ensureCoordinatedSessionVisible(p.sessionId, p.name ?? p.role);
      }
    }

    unsubscribeCoordJournal = coordService.journal.subscribe((event) => {
      if (event.type === 'participant.spawned' && typeof event.data['sessionId'] === 'string') {
        const spawnedSessionId = event.data['sessionId'];
        const label =
          typeof event.data['name'] === 'string'
            ? event.data['name']
            : typeof event.data['role'] === 'string'
              ? event.data['role']
              : undefined;
        void ensureCoordinatedSessionVisible(spawnedSessionId, label).then(() => {
          pluginManager?.events.publish('coordination', 'participant.registered', {
            sessionId: spawnedSessionId,
          });
        });
      }
      pluginManager?.events.publish('coordination', event.type, {
        seq: event.seq,
        type: event.type,
        rootId: event.rootId,
        subjectId: event.subjectId,
        data: event.data,
        ts: event.ts,
      });
    });

    const wire = createFetchWire({
      dirijen,
      clientState,
      logBuffer,
      auth,
      webRoot: join(HERE, 'public'),
      cwd,
      version: serverVersion,
      startedAt: Date.now(),
      turnTimeoutMs,
      hooks: pluginManager.hooks,
      pluginManager,
      coordination: coordService,
      ...(harnessManager === null ? {} : { harnesses: harnessManager }),
      extraModules: [
        createPluginRoutesModule(pluginManager),
        createCoordinationRoutesModule(coordService, pluginManager.hooks),
        ...(opts.extraModules ?? []),
      ],
    });

    const httpServer = opts.httpServer ?? createDefaultHttpServerAdapter();
    const serverHandle = await httpServer.listen({ host, port }, (req, conn) =>
      wire.fetch(req, { remoteAddress: conn.remoteAddress, encrypted: conn.encrypted }),
    );
    const actualPort = serverHandle.port;
    const url = serverHandle.url;

    coordHost = await startCoordHost({
      service: coordService,
      stateDir,
      mode: 'web',
      webUrl: url,
      cwd,
    });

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
          '',
          '  adapters are probed on demand — run `dirijen adapters` to see what is installed',
          '',
        ].join('\n'),
      );
    }

    let closing: Promise<void> | null = null;
    const close = (): Promise<void> => {
      closing ??= (async () => {
        detachLogTap();
        unsubscribeCoordJournal?.();
        await coordHost?.close();
        await coordService?.close();
        await wire.dispose();
        await pluginManager?.manager.shutdown();
        await harnessManager?.dispose();
        await serverHandle.close();
        await dirijen?.close();
        await clientState?.close();
        await auth?.close();
        await webDb?.close();
      })();
      return closing;
    };

    return { url, port: actualPort, host, dirijen, plugins: pluginManager, harnesses: harnessManager, close };
  } catch (error) {
    detachLogTap();
    unsubscribeCoordJournal?.();
    await coordHost?.close().catch(() => {});
    await coordService?.close().catch(() => {});
    await pluginManager?.manager.shutdown().catch(() => {});
    await dirijen?.close().catch(() => {});
    await clientState?.close().catch(() => {});
    await auth?.close().catch(() => {});
    await webDb?.close().catch(() => {});
    throw error;
  }
}

// --- CLI --------------------------------------------------------------------

function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Every value following a repeatable flag (e.g. `--plugin a --plugin b`). */
function argValues(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && argv[i + 1] !== undefined) values.push(argv[i + 1] as string);
  }
  return values;
}

function envTruthy(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

function envNonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim() !== '' ? value : undefined;
}

function optionalInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`invalid integer for ${name}: '${raw}'`);
  }
  return parsed;
}

function applyEnvFile(filePath: string): void {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(filePath);
    return;
  }
  const content = nodeFileSystem.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || Object.hasOwn(process.env, key)) continue;
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      const comment = val.indexOf(' #');
      if (comment >= 0) val = val.slice(0, comment).trim();
    }
    process.env[key] = val;
  }
}

/**
 * Load `.env` files without overwriting variables already set in `process.env`.
 * Only invoked by the CLI entrypoint so programmatic / test calls to
 * `startServer()` remain isolated from host `.env`.
 */
export function loadCliEnvFiles(explicitEnvFile?: string): void {
  if (explicitEnvFile !== undefined) {
    const resolved = resolve(explicitEnvFile);
    if (!nodeFileSystem.existsSync(resolved)) {
      throw new Error(`env file not found: ${resolved}`);
    }
    applyEnvFile(resolved);
    return;
  }

  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(HERE, '.env'),
    resolve(HERE, '..', '..', '.env'),
  ];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (nodeFileSystem.existsSync(candidate)) {
      applyEnvFile(candidate);
    }
  }
}

export function resolveCliStartOptions(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): StartOptions {
  const portRaw = argValue(argv, '--port') ?? envNonEmpty(env['DIRIJEN_WEB_PORT']);
  const turnRaw = argValue(argv, '--turn-timeout') ?? envNonEmpty(env['DIRIJEN_WEB_TURN_TIMEOUT_MS']);
  const hostArg = argValue(argv, '--host') ?? envNonEmpty(env['DIRIJEN_WEB_HOST']);
  const stateDirArg = argValue(argv, '--state-dir') ?? envNonEmpty(env['DIRIJEN_STATE_DIR']);
  const passwordArg = argValue(argv, '--password') ?? envNonEmpty(env['DIRIJEN_WEB_PASSWORD']);
  const passwordFileArg =
    argValue(argv, '--password-file') ?? envNonEmpty(env['DIRIJEN_WEB_PASSWORD_FILE']);
  const tokenArg = argValue(argv, '--token') ?? envNonEmpty(env['DIRIJEN_WEB_TOKEN']);
  const noAuth = argv.includes('--no-auth') || envTruthy(env['DIRIJEN_WEB_NO_AUTH']);
  const trustProxy = argv.includes('--trust-proxy') || envTruthy(env['DIRIJEN_WEB_TRUST_PROXY']);
  const safeMode = argv.includes('--safe-mode') || envTruthy(env['DIRIJEN_WEB_SAFE_MODE']);
  const pluginDirs = [
    ...argValues(argv, '--plugin'),
    ...(envNonEmpty(env['DIRIJEN_WEB_PLUGIN_DIRS'])?.split(',').map((value) => value.trim()).filter(Boolean) ??
      []),
  ];
  // Harness selection mirrors `@dirijen/cli` exactly: `--adapter` repeatable +
  // `DIRIJEN_ADAPTERS`, so one harness list works in both clients.
  const adapters = [
    ...argValues(argv, '--adapter'),
    ...(envNonEmpty(env['DIRIJEN_ADAPTERS'])?.split(',').map((value) => value.trim()).filter(Boolean) ?? []),
  ];
  const adapterDirs = [
    ...argValues(argv, '--adapter-dir'),
    ...(envNonEmpty(env['DIRIJEN_WEB_ADAPTER_DIRS'])?.split(',').map((value) => value.trim()).filter(Boolean) ?? []),
  ];
  const noDefaultAdapters =
    argv.includes('--no-default-adapters') || envTruthy(env['DIRIJEN_WEB_NO_DEFAULT_ADAPTERS']);

  const port = optionalInt(portRaw, 'DIRIJEN_WEB_PORT');
  const turnTimeoutMs = optionalInt(turnRaw, 'DIRIJEN_WEB_TURN_TIMEOUT_MS');

  const accessTtlSeconds = optionalInt(env['DIRIJEN_WEB_ACCESS_TTL_SECONDS'], 'DIRIJEN_WEB_ACCESS_TTL_SECONDS');
  const refreshTtlSeconds = optionalInt(env['DIRIJEN_WEB_REFRESH_TTL_SECONDS'], 'DIRIJEN_WEB_REFRESH_TTL_SECONDS');
  const maxSessionSeconds = optionalInt(env['DIRIJEN_WEB_MAX_SESSION_SECONDS'], 'DIRIJEN_WEB_MAX_SESSION_SECONDS');
  const maxFailedAttemptsPerIp = optionalInt(
    env['DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP'],
    'DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP',
  );
  const maxFailedAttemptsGlobal = optionalInt(
    env['DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL'],
    'DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL',
  );
  const rateLimitWindowMs = optionalInt(env['DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS'], 'DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS');
  const lockoutMs = optionalInt(env['DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS'], 'DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS');

  const authOverrides: StartOptions['auth'] = {
    ...(accessTtlSeconds !== undefined ? { accessTtlSeconds } : {}),
    ...(refreshTtlSeconds !== undefined ? { refreshTtlSeconds } : {}),
    ...(maxSessionSeconds !== undefined ? { maxSessionSeconds } : {}),
    ...(maxFailedAttemptsPerIp !== undefined ? { maxFailedAttemptsPerIp } : {}),
    ...(maxFailedAttemptsGlobal !== undefined ? { maxFailedAttemptsGlobal } : {}),
    ...(rateLimitWindowMs !== undefined ? { rateLimitWindowMs } : {}),
    ...(lockoutMs !== undefined ? { lockoutMs } : {}),
  };

  return {
    ...(port !== undefined ? { port } : {}),
    ...(hostArg !== undefined ? { host: hostArg } : {}),
    ...(stateDirArg !== undefined ? { stateDir: resolve(stateDirArg) } : {}),
    ...(passwordArg !== undefined ? { password: passwordArg } : {}),
    ...(passwordFileArg !== undefined ? { passwordFile: resolve(passwordFileArg) } : {}),
    ...(tokenArg !== undefined ? { token: tokenArg } : {}),
    ...(noAuth ? { noAuth: true } : {}),
    ...(trustProxy ? { trustProxy: true } : {}),
    ...(safeMode ? { safeMode: true } : {}),
    ...(pluginDirs.length > 0 ? { pluginDirs: pluginDirs.map((dir) => resolve(dir)) } : {}),
    ...(adapters.length > 0 ? { adapters } : {}),
    ...(adapterDirs.length > 0 ? { adapterDirs: adapterDirs.map((dir) => resolve(dir)) } : {}),
    ...(noDefaultAdapters ? { noDefaultAdapters: true } : {}),
    ...(turnTimeoutMs !== undefined ? { turnTimeoutMs } : {}),
    ...(Object.keys(authOverrides).length > 0 ? { auth: authOverrides } : {}),
  };
}

async function main(argv: string[]): Promise<void> {
  loadCliEnvFiles(argValue(argv, '--env-file'));
  const running = await startServer(resolveCliStartOptions(argv));

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`\n  ${signal} — closing sessions and shutting down…\n`);
    void running.close().then(() => process.exit(0));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

// Run only when executed directly (`bun server.ts`), not when imported by a test.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`\n  ${errorMessage(error)}\n\n`);
    process.exit(1);
  });
}
