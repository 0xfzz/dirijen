/**
 * Environment loading helpers: canonical comma-list/boolean/integer/duration
 * parsers, a typed reader for hosts, canonical state-dir resolution, and the
 * node-backed home-directory resolver.
 *
 * Pure primitives are re-exported from `config.ts` and `timeouts.ts` so
 * browser consumers can import from `@dirijen/platform/config` without pulling
 * `node:path` / `node:os` through this module.
 */
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  EnvError,
  type EnvRecord,
  envValue,
  homeDirFromEnv,
  LEGACY_STATE_DIR_NAME,
  PLATFORM_ENV_KEYS,
  STATE_DIR_NAME,
} from './config.ts';
import {
  type DurationEnvOptions,
  parseDurationMs,
  parseTimeoutMsEnv,
  type TimeoutEnvOptions,
} from './timeouts.ts';

export {
  CONTRACT_VERSION,
  type ContractVersion,
  EnvError,
  type EnvRecord,
  envValue,
  type HomeDirResolver,
  homeDirFromEnv,
  LEGACY_STATE_DIR_NAME,
  PLATFORM_ENV_KEYS,
  STATE_DIR_ENV_KEY,
  STATE_DIR_NAME,
  WORKSPACE_DIR_NAME,
} from './config.ts';
export {
  type DurationEnvOptions,
  type DurationUnit,
  parseDurationMs,
  parseTimeoutMsEnv,
  type TimeoutEnvOptions,
  timeoutFromEnv,
} from './timeouts.ts';

// ---------------------------------------------------------------------------
// Comma lists
// ---------------------------------------------------------------------------

export interface SplitListOptions {
  /**
   * Remove duplicate entries after trimming while preserving first occurrence.
   * Defaults to `true`; pass `false` to keep duplicates (pre-migration CLI/web
   * behavior).
   */
  readonly dedupe?: boolean | undefined;
}

/**
 * Split one or more comma-separated strings into trimmed, non-empty list
 * entries. Order is preserved; duplicate entries are removed by default.
 */
export function splitListValues(values: readonly string[], options: SplitListOptions = {}): string[] {
  const dedupe = options.dedupe ?? true;
  const seen = dedupe ? new Set<string>() : undefined;
  const result: string[] = [];
  for (const value of values) {
    for (const rawPart of value.split(',')) {
      const item = rawPart.trim();
      if (item === '') continue;
      if (seen !== undefined) {
        if (seen.has(item)) continue;
        seen.add(item);
      }
      result.push(item);
    }
  }
  return result;
}

/**
 * Parse a comma-separated env value. Missing/blank values return `[]`; entries
 * are trimmed, empties filtered, and duplicates removed by default.
 */
export function splitListEnv(value: string | undefined, options: SplitListOptions = {}): string[] {
  return value === undefined ? [] : splitListValues([value], options);
}

// ---------------------------------------------------------------------------
// Boolean / integer env parsers
// ---------------------------------------------------------------------------

export interface BoolEnvOptions {
  readonly key?: string | undefined;
  readonly fallback?: boolean | undefined;
}

const TRUE_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_ENV_VALUES = new Set(['0', 'false', 'no', 'off']);

/**
 * Parse a boolean env value (case-insensitive `true/false/1/0/yes/no/on/off`).
 * Missing/blank returns `fallback`; invalid values throw `EnvError`.
 */
export function parseBoolEnv(
  raw: string | undefined,
  options: BoolEnvOptions & { readonly fallback: boolean },
): boolean;
export function parseBoolEnv(raw: string | undefined, options?: BoolEnvOptions): boolean | undefined;
export function parseBoolEnv(raw: string | undefined, options: BoolEnvOptions = {}): boolean | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (trimmed === undefined || trimmed === '') return options.fallback;
  if (TRUE_ENV_VALUES.has(trimmed)) return true;
  if (FALSE_ENV_VALUES.has(trimmed)) return false;
  throw new EnvError(options.key, raw, 'expected a boolean (true/false/1/0/yes/no/on/off)');
}

export interface IntEnvOptions {
  readonly key?: string | undefined;
  readonly fallback?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

function validateInt(value: number, raw: string | undefined, options: IntEnvOptions): number {
  if (!Number.isSafeInteger(value)) {
    throw new EnvError(options.key, raw, 'expected a safe integer');
  }
  if (options.min !== undefined && value < options.min) {
    throw new EnvError(options.key, raw, `must be >= ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new EnvError(options.key, raw, `must be <= ${options.max}`);
  }
  return value;
}

/**
 * Parse a strict base-10 integer env value (no fractions/exponents/hex).
 * Missing/blank returns `fallback`; invalid values or out-of-range integers
 * throw `EnvError`.
 */
export function parseIntEnv(
  raw: string | undefined,
  options: IntEnvOptions & { readonly fallback: number },
): number;
export function parseIntEnv(raw: string | undefined, options?: IntEnvOptions): number | undefined;
export function parseIntEnv(raw: string | undefined, options: IntEnvOptions = {}): number | undefined {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') {
    return options.fallback === undefined ? undefined : validateInt(options.fallback, undefined, options);
  }
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new EnvError(options.key, raw, 'expected an integer');
  }
  return validateInt(Number(trimmed), raw, options);
}

// ---------------------------------------------------------------------------
// Typed env reader
// ---------------------------------------------------------------------------

type ReaderIntOptions = Omit<IntEnvOptions, 'key'>;
type ReaderDurationOptions = Omit<DurationEnvOptions, 'key'>;

/** Typed environment reader that names its keys in validation errors. */
export interface EnvReader {
  /** Underlying env map. */
  readonly env: EnvRecord;
  /** Non-empty trimmed value or `undefined`. */
  value(key: string): string | undefined;
  /** Non-empty trimmed value; throws `EnvError` when missing/blank. */
  required(key: string): string;
  /** Boolean value; missing/blank returns `fallback` (default `false`). */
  bool(key: string, fallback?: boolean): boolean;
  /** Integer value; missing/blank returns fallback or `undefined`. */
  int(key: string, options: ReaderIntOptions & { readonly fallback: number }): number;
  int(key: string, options?: ReaderIntOptions): number | undefined;
  /** Duration/timeout in ms; missing/blank returns fallback or `undefined`. */
  durationMs(key: string, options: ReaderDurationOptions & { readonly fallback: number }): number;
  durationMs(key: string, options?: ReaderDurationOptions): number | undefined;
  /** Timeout in ms; missing/blank returns `fallback`. */
  timeoutMs(key: string, fallback: number, options?: TimeoutEnvOptions): number;
  /** Comma-separated list (trimmed, empties filtered, deduped by default). */
  list(key: string, options?: SplitListOptions): string[];
}

/** Create a typed reader bound to one env map (defaults to `process.env`). */
export function createEnvReader(env: EnvRecord = process.env): EnvReader {
  function readInt(key: string, options: ReaderIntOptions & { readonly fallback: number }): number;
  function readInt(key: string, options?: ReaderIntOptions): number | undefined;
  function readInt(key: string, options: ReaderIntOptions = {}): number | undefined {
    return parseIntEnv(envValue(env, key), { ...options, key });
  }
  function readDurationMs(
    key: string,
    options: ReaderDurationOptions & { readonly fallback: number },
  ): number;
  function readDurationMs(key: string, options?: ReaderDurationOptions): number | undefined;
  function readDurationMs(key: string, options: ReaderDurationOptions = {}): number | undefined {
    return parseDurationMs(envValue(env, key), { ...options, key });
  }
  return {
    env,
    value: (key) => envValue(env, key),
    required: (key) => {
      const value = envValue(env, key);
      if (value === undefined) throw new EnvError(key, env[key], 'is required');
      return value;
    },
    bool: (key, fallback = false) => parseBoolEnv(envValue(env, key), { key, fallback }),
    int: readInt,
    durationMs: readDurationMs,
    timeoutMs: (key, fallback, options = {}) =>
      parseTimeoutMsEnv(envValue(env, key), { ...options, key, fallback }),
    list: (key, options) => splitListEnv(env[key], options),
  };
}

// ---------------------------------------------------------------------------
// Home + state-dir resolution
// ---------------------------------------------------------------------------

/**
 * Node-backed home resolver: checks `HOME`/`USERPROFILE` through the injected
 * env first, then `fallback` when provided and non-blank, else `os.homedir()`.
 */
export function resolveHomeDir(env: EnvRecord = process.env, fallback?: string): string {
  const fallbackValue = fallback?.trim();
  const fallbackDir = fallbackValue !== undefined && fallbackValue !== '' ? fallbackValue : homedir();
  return homeDirFromEnv(env, fallbackDir);
}

export interface ResolveStateDirOptions {
  /** Explicit `--state-dir` flag value (highest precedence). */
  readonly flag?: string | undefined;
  /** Injected environment map (defaults to `{}`; pass `process.env` at host roots). */
  readonly env?: EnvRecord | undefined;
  /** Explicit home directory override; defaults to `HOME`/`USERPROFILE` in `env`. */
  readonly homeDir?: string | undefined;
  /** Base directory for relative flag/env/home paths (usually `process.cwd()`). */
  readonly cwd?: string | undefined;
}

export interface StateDirCandidates {
  /** Resolved writable global state/config root (`<home>/.dirijen` by default). */
  readonly canonical: string;
  /** Sibling `.ansambel` alias kept for state-dir discovery fallback compatibility. */
  readonly legacy: string;
  /** Ordered discovery candidates: canonical first, then sibling alias (deduped). */
  readonly candidates: readonly string[];
}

/**
 * Derive the sibling `.ansambel` path for a global state root (same parent
 * directory). If the root is already named `.ansambel`, it is returned unchanged.
 * Note: project-local workspace artifacts always live directly under `<cwd>/.ansambel`
 * via {@link WORKSPACE_DIR_NAME}.
 */
export function legacyStateDirFor(stateDir: string): string {
  const resolved = resolve(stateDir);
  if (basename(resolved) === LEGACY_STATE_DIR_NAME) return resolved;
  return join(dirname(resolved), LEGACY_STATE_DIR_NAME);
}

/**
 * Resolve the canonical state directory and legacy discovery alias.
 *
 * Precedence matches existing CLI/runtime/web semantics:
 *   1. explicit `flag` (`--state-dir`) when non-blank;
 *   2. `DIRIJEN_STATE_DIR` from `env` when non-blank;
 *   3. `<home>/<STATE_DIR_NAME>` (`.dirijen`), where `<home>` is `homeDir` or
 *      `HOME` then `USERPROFILE`.
 *
 * Relative flag/env/home values resolve against `cwd` when supplied (otherwise
 * against the host `process.cwd()` via `node:path.resolve`). Defaults are
 * absolute in normal use. The legacy `.ansambel` alias is derived as a sibling
 * of the canonical root for read-only discovery and never selected for writes.
 */
export function resolveStateDirs(options: ResolveStateDirOptions = {}): StateDirCandidates {
  const cwd = options.cwd;
  const env = options.env ?? {};
  const resolveAt = (value: string): string => (cwd !== undefined ? resolve(cwd, value) : resolve(value));

  const flag = options.flag?.trim();
  if (flag !== undefined && flag !== '') {
    const canonical = resolveAt(flag);
    return buildStateDirCandidates(canonical);
  }
  const envDir = envValue(env, PLATFORM_ENV_KEYS.stateDir);
  if (envDir !== undefined) {
    const canonical = resolveAt(envDir);
    return buildStateDirCandidates(canonical);
  }

  const homeOption = options.homeDir?.trim();
  const home = homeOption !== undefined && homeOption !== '' ? homeOption : homeDirFromEnv(env);
  const canonical = cwd !== undefined ? resolve(cwd, home, STATE_DIR_NAME) : resolve(home, STATE_DIR_NAME);
  return buildStateDirCandidates(canonical);
}

function buildStateDirCandidates(canonical: string): StateDirCandidates {
  const legacy = legacyStateDirFor(canonical);
  return {
    canonical,
    legacy,
    candidates: legacy === canonical ? [canonical] : [canonical, legacy],
  };
}

/** Resolve only the canonical writable state directory. */
export function resolveStateDir(options: ResolveStateDirOptions = {}): string {
  return resolveStateDirs(options).canonical;
}

/**
 * Ordered candidate roots `[canonical, legacy]` for read-only discovery
 * fallback (deduped when the canonical root is already `.ansambel`).
 */
export function legacyStateDirs(options: ResolveStateDirOptions = {}): readonly string[] {
  return resolveStateDirs(options).candidates;
}
