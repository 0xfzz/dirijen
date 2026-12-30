/**
 * Shared timeout/duration policy defaults and pure timeout helpers.
 *
 * All timeouts are in milliseconds unless the constant/option name ends in
 * `Seconds` or `Bytes`. Kept free of `node:*` imports so hosts, CLI, web, and
 * browser code can share one source of truth.
 */
import { EnvError, type EnvRecord, envValue } from './config.ts';

/** Default timeout for platform git commands (4s). */
export const DEFAULT_GIT_TIMEOUT_MS = 4_000;
/** Default stdout byte cap for platform git commands (2 MiB). */
export const DEFAULT_GIT_MAX_BYTES = 2 * 1024 * 1024;
/** Default stderr diagnostic cap for git commands (64 KiB). */
export const DEFAULT_GIT_STDERR_MAX_BYTES = 64 * 1024;

/** Back-compat aliases for the original `git.ts` export names. */
export const GIT_DEFAULT_TIMEOUT_MS = DEFAULT_GIT_TIMEOUT_MS;
export const GIT_DEFAULT_MAX_BYTES = DEFAULT_GIT_MAX_BYTES;

/** Default timeout for coordination workspace git commands (30s). */
export const DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS = 30_000;
/** Default output cap for coordination workspace git commands (16 MiB). */
export const DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES = 16 * 1024 * 1024;

/** Default recipe deadlines in milliseconds (matches `RECIPE_DEFAULT_TIMEOUTS`). */
export const DEFAULT_RECIPE_TIMEOUTS = {
  council: 10_000,
  pairReview: 5_000,
  mapReduce: 10_000,
  workflow: 15_000,
} as const;

/** Default attention wait bound for the web server: `0`, an ask waits for its answer. */
export const DEFAULT_WEB_ATTENTION_TIMEOUT_MS = 0;
/** @deprecated Use `DEFAULT_WEB_ATTENTION_TIMEOUT_MS`: it bounds attention waits, not turns. */
export const DEFAULT_WEB_TURN_TIMEOUT_MS = 0;
/** Default timeout for plugin `onLoad`/`onStart` boot hooks (15s). */
export const DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS = 15_000;

/** Default web auth access-token lifetime (15 min). */
export const DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS = 15 * 60;
/** Default web auth refresh-token lifetime (7 days). */
export const DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Default web auth hard session lifetime ceiling (30 days). */
export const DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS = 30 * 24 * 60 * 60;
/** Default failed login attempts per IP before throttling. */
export const DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP = 10;
/** Default failed login attempts globally before throttling. */
export const DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL = 30;
/** Default sliding window for failed login counting (60s). */
export const DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS = 60_000;
/** Default auth lockout duration after throttling trips (60s). */
export const DEFAULT_WEB_AUTH_LOCKOUT_MS = 60_000;

/** Default grace period before SIGKILL when stopping a child process tree (2s). */
export const DEFAULT_PROCESS_KILL_GRACE_MS = 2_000;

/** Grouped view of the shared timeout policy for docs/tests/host overrides. */
export const TIMEOUT_POLICY = {
  git: {
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
    maxBytes: DEFAULT_GIT_MAX_BYTES,
    stderrMaxBytes: DEFAULT_GIT_STDERR_MAX_BYTES,
  },
  coordination: {
    workspaceGit: {
      timeoutMs: DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
      maxBytes: DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
    },
    recipes: DEFAULT_RECIPE_TIMEOUTS,
  },
  web: {
    attentionTimeoutMs: DEFAULT_WEB_ATTENTION_TIMEOUT_MS,
    /** @deprecated Use `attentionTimeoutMs`. */
    turnTimeoutMs: DEFAULT_WEB_TURN_TIMEOUT_MS,
    pluginHookTimeoutMs: DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS,
    auth: {
      accessTtlSeconds: DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS,
      refreshTtlSeconds: DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS,
      maxSessionSeconds: DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS,
      maxFailedAttemptsPerIp: DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP,
      maxFailedAttemptsGlobal: DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL,
      rateLimitWindowMs: DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS,
      lockoutMs: DEFAULT_WEB_AUTH_LOCKOUT_MS,
    },
  },
  process: {
    killGraceMs: DEFAULT_PROCESS_KILL_GRACE_MS,
  },
} as const;

/** Supported duration suffixes for env values. */
export type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd';

export interface DurationEnvOptions {
  /** Env key used in error messages. */
  readonly key?: string | undefined;
  /** Value returned (in ms) when the raw value is missing or blank. */
  readonly fallback?: number | undefined;
  /**
   * Unit applied to bare numeric values (numbers without a suffix). Suffixed
   * values (`500ms`, `30s`, `5m`, `1h`, `2d`) always use their own suffix.
   * Default `'ms'`.
   */
  readonly unit?: DurationUnit | undefined;
  /** Inclusive minimum in milliseconds. Default `0`. */
  readonly minMs?: number | undefined;
  /** Inclusive maximum in milliseconds. */
  readonly maxMs?: number | undefined;
}

export interface TimeoutEnvOptions {
  readonly unit?: DurationUnit | undefined;
  readonly minMs?: number | undefined;
  readonly maxMs?: number | undefined;
}

function validateDurationMs(ms: number, raw: string | undefined, options: DurationEnvOptions): number {
  if (!Number.isFinite(ms)) {
    throw new EnvError(options.key, raw, 'expected a finite duration in milliseconds');
  }
  const value = Math.floor(ms);
  const normalized = value === 0 ? 0 : value;
  const min = options.minMs ?? 0;
  if (normalized < min) {
    throw new EnvError(options.key, raw, `duration must be >= ${min}ms`);
  }
  if (options.maxMs !== undefined && normalized > options.maxMs) {
    throw new EnvError(options.key, raw, `duration must be <= ${options.maxMs}ms`);
  }
  return normalized;
}

function unitMultiplier(unit: string): number | undefined {
  if (unit === 'ms') return 1;
  if (unit === 's') return 1000;
  if (unit === 'm') return 60_000;
  if (unit === 'h') return 3_600_000;
  if (unit === 'd') return 86_400_000;
  return undefined;
}

const DURATION_PATTERN = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(ms|s|m|h|d)?$/i;

/**
 * Parse a duration/timeout string into integer milliseconds.
 *
 * Accepts bare numbers in `options.unit` (default `ms`) or suffixed values with
 * `ms`, `s`, `m`, `h`, or `d` (case-insensitive). Missing/blank raw values
 * return `options.fallback` (validated against `minMs`/`maxMs`). Invalid values
 * throw `EnvError` with the optional `key` and raw value attached.
 */
export function parseDurationMs(
  raw: string | undefined,
  options: DurationEnvOptions & { readonly fallback: number },
): number;
export function parseDurationMs(raw: string | undefined, options?: DurationEnvOptions): number | undefined;
export function parseDurationMs(
  raw: string | undefined,
  options: DurationEnvOptions = {},
): number | undefined {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') {
    return options.fallback === undefined
      ? undefined
      : validateDurationMs(options.fallback, undefined, options);
  }
  const match = DURATION_PATTERN.exec(trimmed);
  if (match === null) {
    throw new EnvError(
      options.key,
      raw,
      "expected a duration in milliseconds (for example '5000', '500ms', '30s', '5m')",
    );
  }
  const amount = Number(match[1]);
  const suffix = match[2]?.toLowerCase();
  const unit = suffix ?? options.unit ?? 'ms';
  const multiplier = unitMultiplier(unit);
  if (multiplier === undefined) {
    throw new EnvError(options.key, raw, `unknown duration unit '${unit}'`);
  }
  return validateDurationMs(amount * multiplier, raw, options);
}

/** Canonical timeout-env parser; identical to {@link parseDurationMs} (result in ms). */
export function parseTimeoutMsEnv(
  raw: string | undefined,
  options: DurationEnvOptions & { readonly fallback: number },
): number;
export function parseTimeoutMsEnv(raw: string | undefined, options?: DurationEnvOptions): number | undefined;
export function parseTimeoutMsEnv(
  raw: string | undefined,
  options: DurationEnvOptions = {},
): number | undefined {
  return parseDurationMs(raw, options);
}

/**
 * Normalize an explicit timeout option (milliseconds): `undefined` uses
 * `fallback`; non-finite/negative values throw `RangeError`; fractions floor.
 * `0` is permitted and means "disabled" for callers that support it.
 */
export function resolveTimeoutMs(value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isFinite(resolved) || resolved < 0) {
    throw new RangeError(
      `timeout must be a non-negative finite number of milliseconds (got ${String(resolved)})`,
    );
  }
  const floored = Math.floor(resolved);
  return floored === 0 ? 0 : floored;
}

/**
 * Read a timeout in milliseconds from `env[key]`, falling back to `fallback`
 * when unset/blank. Bare numbers use `options.unit` (default `ms`); suffixes
 * (`500ms`, `30s`) are accepted. Invalid values throw `EnvError` naming `key`.
 */
export function timeoutFromEnv(
  env: EnvRecord,
  key: string,
  fallback: number,
  options: TimeoutEnvOptions = {},
): number {
  return parseTimeoutMsEnv(envValue(env, key), { ...options, key, fallback });
}
