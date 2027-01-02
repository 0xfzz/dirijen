/**
 * CLI flag and `.env` loading for the `dirijen-web` entrypoint.
 *
 * Kept separate from `startServer()` so programmatic/test callers stay isolated
 * from ambient `.env` credentials; only the CLI entrypoint calls these helpers.
 */

import { parseBudgetFlags } from '@dirijen/coordination';
import type { EnvRecord } from '@dirijen/platform/config';
import { parseIntEnv } from '@dirijen/platform/env';
import { nodeFileSystem } from '@dirijen/platform/fs';
import type { ServerPathPort, StartOptions } from './server-types.ts';
import { parseWebEnv } from './state/server-env.ts';

export interface CliHelperDeps {
  /** Package root used for `.env` fallback discovery (`packages/web`). */
  readonly webRoot: string;
  /** Host path-resolution seam injected by the composition root. */
  readonly paths: ServerPathPort;
}

export function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

/**
 * A limit flag's value in either spelling. A flag with no value reads as `''`, which
 * fails to parse: a mistyped spend limit must not start an unlimited host.
 */
function limitValue(argv: string[], name: string): string | undefined {
  const flag = `--${name}`;
  const inline = argv.find((arg) => arg.startsWith(`${flag}=`));
  if (inline !== undefined) return inline.slice(flag.length + 1);
  return argv.includes(flag) ? (argValue(argv, flag) ?? '') : undefined;
}

/** Every value following a repeatable flag (e.g. `--plugin a --plugin b`). */
function argValues(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && argv[i + 1] !== undefined) values.push(argv[i + 1] as string);
  }
  return values;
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
export function loadCliEnvFiles(explicitEnvFile: string | undefined, deps: CliHelperDeps): void {
  const { webRoot, paths } = deps;
  if (explicitEnvFile !== undefined) {
    const resolved = paths.resolve(explicitEnvFile);
    if (!nodeFileSystem.existsSync(resolved)) {
      throw new Error(`env file not found: ${resolved}`);
    }
    applyEnvFile(resolved);
    return;
  }

  const candidates = [
    paths.resolve(process.cwd(), '.env'),
    paths.resolve(webRoot, '.env'),
    paths.resolve(webRoot, '..', '..', '.env'),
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

function parseFlagInt(raw: string, flag: string, min: number, max: number): number {
  const parsed = parseIntEnv(raw, { key: flag, min, max });
  if (parsed === undefined) {
    throw new Error(`invalid integer for ${flag}: '${raw}'`);
  }
  return parsed;
}

export function resolveCliStartOptions(
  argv: string[],
  deps: CliHelperDeps,
  env: EnvRecord = process.env,
  cwd: string = process.cwd(),
): StartOptions {
  const { paths } = deps;
  const envConfig = parseWebEnv(env);
  const portArg = argValue(argv, '--port');
  // `--turn-timeout` is the deprecated spelling; the bound is on attention waits.
  const timeoutFlag =
    argValue(argv, '--attention-timeout') !== undefined ? '--attention-timeout' : '--turn-timeout';
  const timeoutArg = argValue(argv, timeoutFlag);
  const hostArg = argValue(argv, '--host') ?? envConfig.host;
  const stateDirArg = argValue(argv, '--state-dir') ?? envConfig.stateDir;
  // Argv-only: a workspace `.env` must never choose which files are served.
  const webRootArg = argValue(argv, '--web-root');
  const passwordArg = argValue(argv, '--password') ?? envConfig.password;
  const passwordFileArg = argValue(argv, '--password-file') ?? envConfig.passwordFile;
  const tokenArg = argValue(argv, '--token') ?? envConfig.token;
  const noAuth = argv.includes('--no-auth') || envConfig.noAuth;
  const trustProxy = argv.includes('--trust-proxy') || envConfig.trustProxy;
  const safeMode = argv.includes('--safe-mode') || envConfig.safeMode;
  // Deliberately argv-only: a workspace `.env` must never be able to approve code.
  const trustLocalCode = argv.includes('--trust-local-code');
  // Argv-only for the same reason: it removes a gate on what lands in the repository.
  const skipIntegrationHooks = argv.includes('--skip-integration-hooks');
  // Argv-only too: nothing an agent can write may raise what it may spend.
  const runBudget = parseBudgetFlags((name) => limitValue(argv, name));
  const pluginDirs = [...argValues(argv, '--plugin'), ...envConfig.pluginDirs];
  // Harness selection mirrors `@dirijen/cli` exactly: `--adapter` repeatable +
  // `DIRIJEN_ADAPTERS`, so one harness list works in both clients.
  const adapters = [...argValues(argv, '--adapter'), ...envConfig.adapters];
  const adapterDirs = [...argValues(argv, '--adapter-dir'), ...envConfig.adapterDirs];
  const noDefaultAdapters = argv.includes('--no-default-adapters') || envConfig.noDefaultAdapters;

  const port = portArg !== undefined ? parseFlagInt(portArg, '--port', 1, 65_535) : envConfig.port;
  const attentionTimeoutMs =
    timeoutArg !== undefined
      ? parseFlagInt(timeoutArg, timeoutFlag, 0, Number.MAX_SAFE_INTEGER)
      : envConfig.attentionTimeoutMs;

  return {
    ...(port !== undefined ? { port } : {}),
    ...(hostArg !== undefined ? { host: hostArg } : {}),
    ...(stateDirArg !== undefined ? { stateDir: paths.resolve(cwd, stateDirArg) } : {}),
    ...(webRootArg !== undefined ? { webRoot: paths.resolve(cwd, webRootArg) } : {}),
    ...(passwordArg !== undefined ? { password: passwordArg } : {}),
    ...(passwordFileArg !== undefined ? { passwordFile: paths.resolve(cwd, passwordFileArg) } : {}),
    ...(tokenArg !== undefined ? { token: tokenArg } : {}),
    ...(noAuth ? { noAuth: true } : {}),
    ...(trustProxy ? { trustProxy: true } : {}),
    ...(safeMode ? { safeMode: true } : {}),
    ...(trustLocalCode ? { trustLocalCode: true } : {}),
    ...(skipIntegrationHooks ? { skipIntegrationHooks: true } : {}),
    ...(runBudget !== undefined ? { runBudget } : {}),
    ...(pluginDirs.length > 0 ? { pluginDirs: pluginDirs.map((dir) => paths.resolve(cwd, dir)) } : {}),
    ...(adapters.length > 0 ? { adapters } : {}),
    ...(adapterDirs.length > 0 ? { adapterDirs: adapterDirs.map((dir) => paths.resolve(cwd, dir)) } : {}),
    ...(noDefaultAdapters ? { noDefaultAdapters: true } : {}),
    ...(attentionTimeoutMs !== undefined ? { attentionTimeoutMs } : {}),
    ...(envConfig.pluginHookTimeoutMs !== undefined
      ? { pluginHookTimeoutMs: envConfig.pluginHookTimeoutMs }
      : {}),
    ...(Object.keys(envConfig.auth).length > 0 ? { auth: envConfig.auth } : {}),
  };
}
