/**
 * Browser-safe configuration constants and pure environment helpers shared by
 * server, CLI, scaffold, and UI consumers.
 *
 * This module must stay free of `node:*` imports so it can be bundled for the
 * browser. Node-backed helpers (`resolveHomeDir`, state-dir resolution) live in
 * `env.ts` / the package index and build on these primitives.
 */

export { CONTRACT_VERSION, type ContractVersion } from '@dirijen/protocol';

/** Canonical global per-user Dirijen config and state directory (`<home>/.dirijen`). */
export const STATE_DIR_NAME = '.dirijen';

/**
 * Working-directory folder for all project-local Dirijen artifacts, attachments,
 * coordination worktrees, workspace plugins/adapters, and workspace agent catalog
 * (`<cwd>/.ansambel`).
 */
export const WORKSPACE_DIR_NAME = '.ansambel';

/**
 * @deprecated Use {@link WORKSPACE_DIR_NAME} for `<cwd>/.ansambel` workspace data.
 * Retained as an alias for state-dir discovery compatibility helpers.
 */
export const LEGACY_STATE_DIR_NAME = WORKSPACE_DIR_NAME;

/** Application semver shared by server banners, CLI, scaffold, and UI. */
export const APP_VERSION = '0.1.0';

/** Default TCP port for the Dirijen web server. */
export const DEFAULT_WEB_PORT = 8788;

/** Default TCP port for the deterministic fixture dev server (`web/scripts/dev-fixture.ts`). */
export const DEFAULT_DEV_FIXTURE_PORT = 8792;

/**
 * Canonical environment variable names owned by the platform layer. Hosts add
 * feature-specific keys next to these instead of redefining platform ones.
 */
export const PLATFORM_ENV_KEYS = {
  stateDir: 'DIRIJEN_STATE_DIR',
  home: 'HOME',
  userProfile: 'USERPROFILE',
} as const;

/** Convenience alias for the state-dir override environment variable. */
export const STATE_DIR_ENV_KEY = PLATFORM_ENV_KEYS.stateDir;

/** Read-only environment map (matches `process.env` shape). */
export type EnvRecord = Readonly<Record<string, string | undefined>>;

/**
 * Read a non-empty trimmed environment value, returning `undefined` when the
 * variable is missing or whitespace-only.
 */
export function envValue(env: EnvRecord, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Typed error thrown by environment parsers with the offending key/value. */
export class EnvError extends Error {
  readonly key: string | undefined;
  readonly rawValue: string | undefined;

  constructor(key: string | undefined, rawValue: string | undefined, reason: string) {
    const target = key === undefined ? 'environment value' : key;
    const shown = rawValue === undefined ? '' : `='${rawValue}'`;
    super(`invalid ${target}${shown}: ${reason}`);
    this.name = 'EnvError';
    this.key = key;
    this.rawValue = rawValue;
  }
}

/**
 * Pure home-directory resolver signature: `(env, fallback?) => absolute-or-
 * caller-provided home path`.
 */
export type HomeDirResolver = (env: EnvRecord, fallback?: string) => string;

/**
 * Resolve the home directory from an injected environment.
 *
 * Precedence is deterministic on every OS: trimmed `HOME` (POSIX convention)
 * first, then trimmed `USERPROFILE` (Windows convention). When both are unset
 * or blank, `fallback` is used; callers needing the host OS default pass
 * `homedir()` (see node-backed `resolveHomeDir`). Throws `EnvError` when no
 * value can be resolved.
 */
export function homeDirFromEnv(env: EnvRecord, fallback?: string): string {
  const fromEnv = envValue(env, PLATFORM_ENV_KEYS.home) ?? envValue(env, PLATFORM_ENV_KEYS.userProfile);
  if (fromEnv !== undefined) return fromEnv;
  const fallbackValue = fallback?.trim();
  if (fallbackValue !== undefined && fallbackValue !== '') return fallbackValue;
  throw new EnvError(
    undefined,
    undefined,
    `home directory is not set (${PLATFORM_ENV_KEYS.home}/${PLATFORM_ENV_KEYS.userProfile}) and no fallback was provided`,
  );
}
