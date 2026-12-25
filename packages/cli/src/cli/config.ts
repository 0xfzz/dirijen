/**
 * Single owner for CLI configuration resolution (flags -> env -> defaults).
 *
 * The CLI reads `DIRIJEN_STATE_DIR`/`DIRIJEN_ADAPTERS` plus CLI tunables through
 * one resolver built on `@dirijen/platform/env`, so the top-level binary and
 * `dirijen agent` commands target the same state directory, adapter list,
 * timeout budgets, and daemon polling policy. Commands pass their injected
 * `CliContext` (`env`, `cwd`, `homeDir`) so tests never mutate process globals.
 */
import type { EnvRecord } from '@dirijen/platform/config';
import {
  createEnvReader,
  resolveHomeDir,
  resolveStateDirs,
  STATE_DIR_ENV_KEY,
  type StateDirCandidates,
} from '@dirijen/platform/env';
import { parseCount } from './parsing.ts';
import { wrapperSpecifiers } from './wrapper-spec.ts';

/** Environment keys consumed by CLI configuration resolution. */
export const CLI_ENV_KEYS = {
  stateDir: STATE_DIR_ENV_KEY,
  adapters: 'DIRIJEN_ADAPTERS',
  waitTimeoutSeconds: 'DIRIJEN_CLI_WAIT_TIMEOUT_SECONDS',
  askTimeoutSeconds: 'DIRIJEN_CLI_ASK_TIMEOUT_SECONDS',
  daemonIdleTtlSeconds: 'DIRIJEN_CLI_DAEMON_IDLE_TTL_SECONDS',
  daemonReadyTimeoutMs: 'DIRIJEN_CLI_DAEMON_READY_TIMEOUT_MS',
  daemonPollTimeoutMs: 'DIRIJEN_CLI_DAEMON_POLL_TIMEOUT_MS',
  daemonStartAttempts: 'DIRIJEN_CLI_DAEMON_START_ATTEMPTS',
  daemonPollIntervalMs: 'DIRIJEN_CLI_DAEMON_POLL_INTERVAL_MS',
} as const;

/** Default values preserve the pre-config CLI behavior exactly. */
export const CLI_DEFAULTS = {
  waitTimeoutSeconds: 300,
  askTimeoutSeconds: 180,
  daemonIdleTtlSeconds: 300,
  daemonReadyTimeoutMs: 500,
  daemonPollTimeoutMs: 300,
  daemonStartAttempts: 100,
  daemonPollIntervalMs: 30,
} as const;

/** Non-numeric CLI/agent defaults (kept named so commands do not scatter literals). */
export const CLI_AGENT_DEFAULTS = {
  costTier: 'standard',
  scope: 'db',
  priority: 0,
  workspaceMode: 'shared',
  messageKind: 'instruction',
  channelKind: 'notice',
} as const;

export type CliTimeoutKind = 'wait' | 'ask';

export const CLI_TIMEOUT_DEFAULTS: Readonly<Record<CliTimeoutKind, number>> = {
  wait: CLI_DEFAULTS.waitTimeoutSeconds,
  ask: CLI_DEFAULTS.askTimeoutSeconds,
};

export const CLI_TIMEOUT_ENV_KEYS: Readonly<Record<CliTimeoutKind, string>> = {
  wait: CLI_ENV_KEYS.waitTimeoutSeconds,
  ask: CLI_ENV_KEYS.askTimeoutSeconds,
};

/** Minimal flag source accepted by the resolver (matches `Args`). */
export interface CliFlagSource {
  flag(name: string): string | undefined;
  all?(name: string): readonly string[];
  readonly command?: string | undefined;
  positional?(index: number): string | undefined;
}

/** Convert seconds to milliseconds at the CLI's seconds→ms boundary. */
export function secondsToMilliseconds(seconds: number): number {
  return seconds * 1000;
}

/** Parse `--timeout` seconds into milliseconds (unchanged legacy grammar). */
export function parseTimeoutMsRaw(raw: string | undefined, fallbackSeconds: number): number {
  if (raw === undefined) return secondsToMilliseconds(fallbackSeconds);
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`--timeout must be a non-negative number of seconds (got '${raw}')`);
  }
  return Math.floor(secondsToMilliseconds(seconds));
}

export interface ResolveCliTimeoutInput {
  readonly flagRaw?: string | undefined;
  readonly env?: EnvRecord | undefined;
  readonly kind?: CliTimeoutKind | undefined;
  readonly fallbackSeconds?: number | undefined;
  readonly envKey?: string | undefined;
}

/** Resolve a `--timeout` flag -> env seconds -> default into milliseconds. */
export function resolveCliTimeoutMs(input: ResolveCliTimeoutInput): number {
  const fallbackSeconds =
    input.fallbackSeconds ??
    (input.kind !== undefined ? CLI_TIMEOUT_DEFAULTS[input.kind] : CLI_DEFAULTS.waitTimeoutSeconds);
  if (input.flagRaw !== undefined) return parseTimeoutMsRaw(input.flagRaw, fallbackSeconds);
  const envKey = input.envKey ?? (input.kind !== undefined ? CLI_TIMEOUT_ENV_KEYS[input.kind] : undefined);
  if (envKey !== undefined) {
    const seconds = createEnvReader(input.env ?? {}).int(envKey, { min: 0 });
    if (seconds !== undefined) return secondsToMilliseconds(seconds);
  }
  return secondsToMilliseconds(fallbackSeconds);
}

function inferTimeoutKind(args: CliFlagSource | undefined): CliTimeoutKind | undefined {
  if (args === undefined) return undefined;
  if (args.command === 'agent') {
    const sub = args.positional?.(0);
    return sub === 'ask' || sub === 'inbox' || sub === 'channel' ? 'ask' : 'wait';
  }
  if (args.command === 'wait' || args.command === 'spawn') return 'wait';
  return undefined;
}

export interface CliDaemonConfig {
  readonly idleTtlSeconds: number;
  readonly readyTimeoutMs: number;
  readonly pollTimeoutMs: number;
  readonly startAttempts: number;
  readonly pollIntervalMs: number;
}

export interface CliTimeoutsConfig {
  readonly waitMs: number;
  readonly askMs: number;
}

export interface CliConfig {
  readonly cwd: string;
  readonly env: EnvRecord;
  readonly homeDir: string;
  /** Canonical writable root plus read-only legacy `.ansambel` candidates. */
  readonly stateDirs: StateDirCandidates;
  readonly stateDir: string;
  readonly legacyStateDirs: readonly string[];
  readonly adapters: readonly string[];
  readonly timeouts: CliTimeoutsConfig;
  readonly daemon: CliDaemonConfig;
}

export interface ResolveCliConfigInput {
  readonly args?: CliFlagSource | undefined;
  readonly env?: EnvRecord | undefined;
  readonly cwd?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly timeoutKind?: CliTimeoutKind | undefined;
}

/**
 * Resolve CLI configuration from injected flags/env/cwd/home.
 *
 * Precedence for each value is flags -> environment -> named defaults.
 * Invalid environment values throw `EnvError` naming the key and raw value.
 */
export function resolveCliConfig(input: ResolveCliConfigInput = {}): CliConfig {
  const env = input.env ?? {};
  const cwd = input.cwd ?? process.cwd();
  const homeDir = input.homeDir ?? resolveHomeDir(env);
  const reader = createEnvReader(env);
  const args = input.args;
  const stateDirs = resolveStateDirs({
    flag: args?.flag('state-dir'),
    env,
    homeDir,
    cwd,
  });
  const flagAdapters = args?.all?.('adapter') ?? [];
  const adapters = wrapperSpecifiers(flagAdapters, env[CLI_ENV_KEYS.adapters]);
  const timeoutKind = input.timeoutKind ?? inferTimeoutKind(args);
  const timeoutFlag = args?.flag('timeout');
  const resolveKind = (kind: CliTimeoutKind): number => {
    const flagApplies = timeoutFlag !== undefined && (timeoutKind === kind || timeoutKind === undefined);
    return resolveCliTimeoutMs({
      ...(flagApplies ? { flagRaw: timeoutFlag } : {}),
      env,
      kind,
    });
  };
  const waitMs = resolveKind('wait');
  const askMs = resolveKind('ask');
  const idleTtlFlag = args?.flag('idle-ttl');
  const daemonIdleTtlSeconds =
    parseCount('idle-ttl', idleTtlFlag) ??
    reader.int(CLI_ENV_KEYS.daemonIdleTtlSeconds, { min: 0 }) ??
    CLI_DEFAULTS.daemonIdleTtlSeconds;

  return {
    cwd,
    env,
    homeDir,
    stateDirs,
    stateDir: stateDirs.canonical,
    legacyStateDirs: stateDirs.candidates.slice(1),
    adapters,
    timeouts: { waitMs, askMs },
    daemon: {
      idleTtlSeconds: daemonIdleTtlSeconds,
      readyTimeoutMs:
        reader.int(CLI_ENV_KEYS.daemonReadyTimeoutMs, { min: 1 }) ?? CLI_DEFAULTS.daemonReadyTimeoutMs,
      pollTimeoutMs:
        reader.int(CLI_ENV_KEYS.daemonPollTimeoutMs, { min: 1 }) ?? CLI_DEFAULTS.daemonPollTimeoutMs,
      startAttempts:
        reader.int(CLI_ENV_KEYS.daemonStartAttempts, { min: 1 }) ?? CLI_DEFAULTS.daemonStartAttempts,
      pollIntervalMs:
        reader.int(CLI_ENV_KEYS.daemonPollIntervalMs, { min: 1 }) ?? CLI_DEFAULTS.daemonPollIntervalMs,
    },
  };
}
