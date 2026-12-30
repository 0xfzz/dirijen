/**
 * Typed environment loader for the Dirijen web server (`StartOptions`/CLI).
 *
 * One owner for the `DIRIJEN_WEB_*` / `DIRIJEN_ADAPTERS` vocabulary. Values are
 * parsed through `@dirijen/platform/env` so invalid startup configuration throws
 * `EnvError` naming the offending key and raw value instead of failing later in
 * request handling or auth startup.
 */
import { type EnvRecord, STATE_DIR_ENV_KEY } from '@dirijen/platform/config';
import { createEnvReader } from '@dirijen/platform/env';

export const WEB_ENV_KEYS = {
  stateDir: STATE_DIR_ENV_KEY,
  host: 'DIRIJEN_WEB_HOST',
  port: 'DIRIJEN_WEB_PORT',
  password: 'DIRIJEN_WEB_PASSWORD',
  passwordFile: 'DIRIJEN_WEB_PASSWORD_FILE',
  token: 'DIRIJEN_WEB_TOKEN',
  noAuth: 'DIRIJEN_WEB_NO_AUTH',
  trustProxy: 'DIRIJEN_WEB_TRUST_PROXY',
  safeMode: 'DIRIJEN_WEB_SAFE_MODE',
  pluginDirs: 'DIRIJEN_WEB_PLUGIN_DIRS',
  adapters: 'DIRIJEN_ADAPTERS',
  adapterDirs: 'DIRIJEN_WEB_ADAPTER_DIRS',
  noDefaultAdapters: 'DIRIJEN_WEB_NO_DEFAULT_ADAPTERS',
  attentionTimeoutMs: 'DIRIJEN_WEB_ATTENTION_TIMEOUT_MS',
  /** Deprecated name of `attentionTimeoutMs`; the new variable wins. */
  turnTimeoutMs: 'DIRIJEN_WEB_TURN_TIMEOUT_MS',
  pluginHookTimeoutMs: 'DIRIJEN_WEB_PLUGIN_HOOK_TIMEOUT_MS',
  auth: {
    allowedHosts: 'DIRIJEN_WEB_ALLOWED_HOSTS',
    accessTtlSeconds: 'DIRIJEN_WEB_ACCESS_TTL_SECONDS',
    refreshTtlSeconds: 'DIRIJEN_WEB_REFRESH_TTL_SECONDS',
    maxSessionSeconds: 'DIRIJEN_WEB_MAX_SESSION_SECONDS',
    maxFailedAttemptsPerIp: 'DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP',
    maxFailedAttemptsGlobal: 'DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL',
    rateLimitWindowMs: 'DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS',
    lockoutMs: 'DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS',
  },
} as const;

export interface WebAuthEnvConfig {
  readonly allowedHosts?: readonly string[];
  readonly accessTtlSeconds?: number;
  readonly refreshTtlSeconds?: number;
  readonly maxSessionSeconds?: number;
  readonly maxFailedAttemptsPerIp?: number;
  readonly maxFailedAttemptsGlobal?: number;
  readonly rateLimitWindowMs?: number;
  readonly lockoutMs?: number;
}

export interface WebEnvConfig {
  readonly host?: string;
  readonly port?: number;
  readonly stateDir?: string;
  readonly password?: string;
  readonly passwordFile?: string;
  readonly token?: string;
  readonly noAuth: boolean;
  readonly trustProxy: boolean;
  readonly safeMode: boolean;
  readonly pluginDirs: readonly string[];
  readonly adapters: readonly string[];
  readonly adapterDirs: readonly string[];
  readonly noDefaultAdapters: boolean;
  readonly attentionTimeoutMs?: number;
  readonly pluginHookTimeoutMs?: number;
  readonly auth: WebAuthEnvConfig;
}

const MAX_PORT = 65_535;

/** Parse and validate every supported web-server environment variable. */
export function parseWebEnv(env: EnvRecord = process.env): WebEnvConfig {
  const reader = createEnvReader(env);
  const host = reader.value(WEB_ENV_KEYS.host);
  const port = reader.int(WEB_ENV_KEYS.port, { min: 1, max: MAX_PORT });
  const stateDir = reader.value(WEB_ENV_KEYS.stateDir);
  const password = reader.value(WEB_ENV_KEYS.password);
  const passwordFile = reader.value(WEB_ENV_KEYS.passwordFile);
  const token = reader.value(WEB_ENV_KEYS.token);
  const legacyTimeoutMs = reader.durationMs(WEB_ENV_KEYS.turnTimeoutMs, { minMs: 0 });
  const attentionTimeoutMs =
    reader.durationMs(WEB_ENV_KEYS.attentionTimeoutMs, { minMs: 0 }) ?? legacyTimeoutMs;
  const pluginHookTimeoutMs = reader.durationMs(WEB_ENV_KEYS.pluginHookTimeoutMs, { minMs: 0 });

  const allowedHosts = reader.list(WEB_ENV_KEYS.auth.allowedHosts);
  const accessTtlSeconds = reader.int(WEB_ENV_KEYS.auth.accessTtlSeconds, { min: 1 });
  const refreshTtlSeconds = reader.int(WEB_ENV_KEYS.auth.refreshTtlSeconds, { min: 1 });
  const maxSessionSeconds = reader.int(WEB_ENV_KEYS.auth.maxSessionSeconds, { min: 1 });
  const maxFailedAttemptsPerIp = reader.int(WEB_ENV_KEYS.auth.maxFailedAttemptsPerIp, { min: 1 });
  const maxFailedAttemptsGlobal = reader.int(WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal, { min: 1 });
  const rateLimitWindowMs = reader.int(WEB_ENV_KEYS.auth.rateLimitWindowMs, { min: 1 });
  const lockoutMs = reader.int(WEB_ENV_KEYS.auth.lockoutMs, { min: 1 });
  const auth: WebAuthEnvConfig = {
    ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
    ...(accessTtlSeconds !== undefined ? { accessTtlSeconds } : {}),
    ...(refreshTtlSeconds !== undefined ? { refreshTtlSeconds } : {}),
    ...(maxSessionSeconds !== undefined ? { maxSessionSeconds } : {}),
    ...(maxFailedAttemptsPerIp !== undefined ? { maxFailedAttemptsPerIp } : {}),
    ...(maxFailedAttemptsGlobal !== undefined ? { maxFailedAttemptsGlobal } : {}),
    ...(rateLimitWindowMs !== undefined ? { rateLimitWindowMs } : {}),
    ...(lockoutMs !== undefined ? { lockoutMs } : {}),
  };

  return {
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(passwordFile !== undefined ? { passwordFile } : {}),
    ...(token !== undefined ? { token } : {}),
    noAuth: reader.bool(WEB_ENV_KEYS.noAuth),
    trustProxy: reader.bool(WEB_ENV_KEYS.trustProxy),
    safeMode: reader.bool(WEB_ENV_KEYS.safeMode),
    pluginDirs: reader.list(WEB_ENV_KEYS.pluginDirs),
    adapters: reader.list(WEB_ENV_KEYS.adapters),
    adapterDirs: reader.list(WEB_ENV_KEYS.adapterDirs),
    noDefaultAdapters: reader.bool(WEB_ENV_KEYS.noDefaultAdapters),
    ...(attentionTimeoutMs !== undefined ? { attentionTimeoutMs } : {}),
    ...(pluginHookTimeoutMs !== undefined ? { pluginHookTimeoutMs } : {}),
    auth,
  };
}
