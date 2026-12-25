/**
 * Shared helpers for harness adapters: pure data/text helpers plus the default
 * host bindings for env, home, and config-directory resolution.
 *
 * Pure decisions live in `helpers-pure.ts` without OS/FS imports; callers can
 * inject env, home, and fallback values through options instead of relying on
 * process globals.
 */
import { join } from 'node:path';
import { homeDirFromEnv } from '@dirijen/platform/config';
import { resolveHomeDir as resolvePlatformHomeDir } from '@dirijen/platform/env';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { type EnvRecord, mergeEnv } from './helpers-pure.ts';

export * from './helpers-pure.ts';

/**
 * Merge runtime/process env with caller overrides so partial `settings.env`
 * never drops `HOME`, `PATH`, or provider keys inherited from the host env.
 *
 * The host env is injected via `ctx.env()` or the explicit `hostEnv` argument;
 * no ambient process global is read here.
 */
export function mergeRuntimeEnv(
  ctx?: Pick<AdapterCtx, 'env'>,
  callerEnv?: Record<string, string | undefined>,
  hostEnv: EnvRecord = {},
): Record<string, string | undefined> {
  return mergeEnv(ctx ? ctx.env() : hostEnv, callerEnv);
}

/**
 * Resolve a harness config directory: explicit setting -> env var -> `$HOME/<defaultSubpath>`.
 */
export function resolveConfigDir(opts: {
  explicit?: string;
  envVar?: string;
  defaultSubpath: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  /** Fallback home when neither env nor `homeDir` provides one; defaults to `os.homedir()`. */
  fallbackHome?: string;
}): string {
  const explicit = opts.explicit?.trim();
  if (explicit) return explicit;
  const fromEnv = opts.envVar ? opts.env?.[opts.envVar]?.trim() : undefined;
  if (fromEnv) return fromEnv;
  return join(resolveHomeDir(opts.env, opts.homeDir, opts.fallbackHome), opts.defaultSubpath);
}

/**
 * Resolve a home directory from injected `env`, an explicit `homeDir`, or the
 * host default through the platform resolver (`HOME` → `USERPROFILE` →
 * explicit fallback → `os.homedir()`).
 */
export function resolveHomeDir(
  env?: Record<string, string | undefined>,
  homeDir?: string,
  fallbackHome?: string,
): string {
  const explicit = homeDir?.trim();
  const fallback = explicit !== undefined && explicit !== '' ? homeDir : fallbackHome;
  // Resolve env/fallback through the pure platform resolver first so no host
  // homedir() probe runs when a caller already injected a home.
  try {
    return homeDirFromEnv(env ?? {}, fallback);
  } catch {
    return resolvePlatformHomeDir(env ?? {}, fallback);
  }
}

/**
 * Resolve an XDG base directory: trimmed env override when non-empty, else the
 * XDG default beneath the resolved home directory.
 */
function resolveXdgBase(
  envVar: string,
  fallback: readonly string[],
  env?: Record<string, string | undefined>,
  homeDir?: string,
  fallbackHome?: string,
): string {
  const override = env?.[envVar]?.trim();
  if (override) return override;
  return join(resolveHomeDir(env, homeDir, fallbackHome), ...fallback);
}

/** Resolve `$XDG_CONFIG_HOME`, defaulting to `$HOME/.config`. */
export function xdgConfigHome(
  env?: Record<string, string | undefined>,
  homeDir?: string,
  fallbackHome?: string,
): string {
  return resolveXdgBase('XDG_CONFIG_HOME', ['.config'], env, homeDir, fallbackHome);
}

/** Resolve `$XDG_DATA_HOME`, defaulting to `$HOME/.local/share`. */
export function xdgDataHome(
  env?: Record<string, string | undefined>,
  homeDir?: string,
  fallbackHome?: string,
): string {
  return resolveXdgBase('XDG_DATA_HOME', ['.local', 'share'], env, homeDir, fallbackHome);
}
