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
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT_VERSION, createDirijen, type Dirijen } from '@dirijen/core';
import type { AgentAdapter } from '@dirijen/core/adapter';
import { type AdapterSpec, defineExecAdapter } from '@dirijen/exec';
import { type AuthOptions, createAuthService } from './src/server/auth.ts';
import { createClientState } from './src/server/client-state.ts';
import {
  createDefaultHarnessProviders,
  type HarnessProvider,
  resolveHarnessProviders,
} from './src/server/harness-registry.ts';
import { createDefaultHttpServerAdapter, type HttpServerAdapter } from './src/server/http-server.ts';
import { LogBuffer, tapStderrLogs } from './src/server/log-buffer.ts';
import { openWebDatabase } from './src/server/state/sqlite-db.ts';
import { createFetchWire, type WireModule } from './src/server/wire.ts';
import {
  createPluginManager,
  discoverPluginHarnessProviders,
  type PluginManager,
} from './src/server/plugins/manager.ts';
import { defaultPluginSources, type PluginSource } from './src/server/plugins/discovery.ts';
import { createPluginRoutesModule } from './src/server/routes/plugins.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface StartOptions {
  port?: number;
  host?: string;
  /** Where core persists sessions, auth families, and the event log. */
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
  /** Silence the boot banner (the test wants clean output). */
  quiet?: boolean;
  /** Replace the default wrappers (an empty list runs with only `adapterSpecs`). */
  wrappers?: { adapters: AgentAdapter[]; adapterSpecs: AdapterSpec[] };
  /** Pluggable harness provider registry (used when `wrappers` is not supplied). */
  providers?: readonly HarnessProvider[];
  /** Additional Hono wire route modules mounted onto the API server. */
  extraModules?: readonly WireModule[];
  /** Override HTTP server adapter (`Bun.serve` on Bun, `node:http` fallback on Node). */
  httpServer?: HttpServerAdapter;
  /** `--safe-mode`: boot only `layer === 'builtin'` plugins (PRD §8.3). */
  safeMode?: boolean;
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
  close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

async function resolvePasswordOption(opts: StartOptions): Promise<string | undefined> {
  const inline = opts.password ?? opts.token;
  if (inline !== undefined) return inline;
  if (opts.passwordFile !== undefined) {
    const raw = await readFile(opts.passwordFile, 'utf8');
    return raw.replace(/\r?\n$/, '');
  }
  return undefined;
}

export async function startServer(opts: StartOptions = {}): Promise<Running> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8788;
  const stateDir = opts.stateDir ?? process.env.DIRIJEN_STATE_DIR ?? join(homedir(), '.dirijen');
  const turnTimeoutMs =
    opts.turnTimeoutMs ?? Number(process.env.DIRIJEN_WEB_TURN_TIMEOUT_MS ?? 5 * 60 * 1000);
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

    const pluginSources =
      opts.pluginSources ?? defaultPluginSources(process.cwd(), homedir(), opts.pluginDirs ?? []);
    const pluginProviders = opts.wrappers
      ? []
      : await discoverPluginHarnessProviders({
          db: webDb.db,
          sources: pluginSources,
          safeMode: opts.safeMode ?? false,
          logBuffer,
        });
    // Built-in wrappers are loaded only when no explicit provider list was supplied.
    const configuredProviders = opts.providers;
    const defaultProviders = configuredProviders === undefined ? await createDefaultHarnessProviders() : [];
    const combinedProviders = [...defaultProviders, ...(configuredProviders ?? []), ...pluginProviders];
    const wrappers = opts.wrappers
      ? { adapters: opts.wrappers.adapters ?? [], adapterSpecs: opts.wrappers.adapterSpecs ?? [] }
      : await resolveHarnessProviders(combinedProviders);
    const specs = [...wrappers.adapterSpecs, ...(opts.adapterSpecs ?? [])].map((spec) =>
      defineExecAdapter(spec),
    );
    dirijen = await createDirijen({
      stateDir,
      // A human is watching a browser: unanswered attention should wait, not
      // silently resolve. Per-adapter capability still wins (only `agy` can ask).
      interactive: true,
      onNoAnswer: 'deny',
      strict: true,
      adapters: [...wrappers.adapters, ...specs],
    });

    clientState = await createClientState(stateDir, undefined, webDb);

    pluginManager = await createPluginManager({
      db: webDb.db,
      dirijen,
      clientState,
      auth,
      logBuffer,
      version: '0.1.0',
      startedAt: Date.now(),
      cwd: process.cwd(),
      defaultTurnTimeoutMs: turnTimeoutMs,
      sources: pluginSources,
      safeMode: opts.safeMode ?? false,
      harnessProviders: combinedProviders.map((p) => ({ id: p.id })),
    });

    const wire = createFetchWire({
      dirijen,
      clientState,
      logBuffer,
      auth,
      webRoot: join(HERE, 'public'),
      version: '0.1.0',
      startedAt: Date.now(),
      turnTimeoutMs,
      hooks: pluginManager.hooks,
      pluginManager,
      extraModules: [createPluginRoutesModule(pluginManager), ...(opts.extraModules ?? [])],
    });

    const httpServer = opts.httpServer ?? createDefaultHttpServerAdapter();
    const serverHandle = await httpServer.listen({ host, port }, (req, conn) =>
      wire.fetch(req, { remoteAddress: conn.remoteAddress, encrypted: conn.encrypted }),
    );
    const actualPort = serverHandle.port;
    const url = serverHandle.url;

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
        wire.dispose();
        await pluginManager?.manager.shutdown();
        await serverHandle.close();
        await dirijen?.close();
        await clientState?.close();
        await auth?.close();
        await webDb?.close();
      })();
      return closing;
    };

    return { url, port: actualPort, host, dirijen, plugins: pluginManager, close };
  } catch (error) {
    detachLogTap();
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
  const content = readFileSync(filePath, 'utf8');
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
    if (!existsSync(resolved)) {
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
    if (existsSync(candidate)) {
      applyEnvFile(candidate);
    }
  }
}

export function resolveCliStartOptions(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): StartOptions {
  const portRaw = argValue(argv, '--port') ?? envNonEmpty(env.DIRIJEN_WEB_PORT);
  const turnRaw = argValue(argv, '--turn-timeout') ?? envNonEmpty(env.DIRIJEN_WEB_TURN_TIMEOUT_MS);
  const hostArg = argValue(argv, '--host') ?? envNonEmpty(env.DIRIJEN_WEB_HOST);
  const stateDirArg = argValue(argv, '--state-dir') ?? envNonEmpty(env.DIRIJEN_STATE_DIR);
  const passwordArg = argValue(argv, '--password') ?? envNonEmpty(env.DIRIJEN_WEB_PASSWORD);
  const passwordFileArg =
    argValue(argv, '--password-file') ?? envNonEmpty(env.DIRIJEN_WEB_PASSWORD_FILE);
  const tokenArg = argValue(argv, '--token') ?? envNonEmpty(env.DIRIJEN_WEB_TOKEN);
  const noAuth = argv.includes('--no-auth') || envTruthy(env.DIRIJEN_WEB_NO_AUTH);
  const trustProxy = argv.includes('--trust-proxy') || envTruthy(env.DIRIJEN_WEB_TRUST_PROXY);
  const safeMode = argv.includes('--safe-mode') || envTruthy(env.DIRIJEN_WEB_SAFE_MODE);
  const pluginDirs = [
    ...argValues(argv, '--plugin'),
    ...(envNonEmpty(env.DIRIJEN_WEB_PLUGIN_DIRS)?.split(',').map((value) => value.trim()).filter(Boolean) ??
      []),
  ];

  const port = optionalInt(portRaw, 'DIRIJEN_WEB_PORT');
  const turnTimeoutMs = optionalInt(turnRaw, 'DIRIJEN_WEB_TURN_TIMEOUT_MS');

  const accessTtlSeconds = optionalInt(env.DIRIJEN_WEB_ACCESS_TTL_SECONDS, 'DIRIJEN_WEB_ACCESS_TTL_SECONDS');
  const refreshTtlSeconds = optionalInt(env.DIRIJEN_WEB_REFRESH_TTL_SECONDS, 'DIRIJEN_WEB_REFRESH_TTL_SECONDS');
  const maxSessionSeconds = optionalInt(env.DIRIJEN_WEB_MAX_SESSION_SECONDS, 'DIRIJEN_WEB_MAX_SESSION_SECONDS');
  const maxFailedAttemptsPerIp = optionalInt(
    env.DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP,
    'DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP',
  );
  const maxFailedAttemptsGlobal = optionalInt(
    env.DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL,
    'DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL',
  );
  const rateLimitWindowMs = optionalInt(env.DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS, 'DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS');
  const lockoutMs = optionalInt(env.DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS, 'DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS');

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
    process.stderr.write(`\n  ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}
