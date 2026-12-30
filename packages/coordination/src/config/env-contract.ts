/**
 * Agent environment contract.
 *
 * One builder owns the `DIRIJEN_AGENT_*` / `DIRIJEN_STATE_DIR` vocabulary and
 * one sanitizer owns child env stripping. Hosts inject the base env; all
 * participant launch paths build their values through this module.
 */
import { STATE_DIR_ENV_KEY } from '@dirijen/platform/config';

export const AGENT_ENV_KEYS = {
  id: 'DIRIJEN_AGENT_ID',
  root: 'DIRIJEN_AGENT_ROOT',
  role: 'DIRIJEN_AGENT_ROLE',
  parent: 'DIRIJEN_AGENT_PARENT',
  depth: 'DIRIJEN_AGENT_DEPTH',
  token: 'DIRIJEN_AGENT_TOKEN',
  endpoint: 'DIRIJEN_AGENT_ENDPOINT',
  stateDir: STATE_DIR_ENV_KEY,
} as const;

export const AGENT_ENV_PREFIX = 'DIRIJEN_AGENT_';
export const WEB_ENV_PREFIX = 'DIRIJEN_WEB_';
export const DEFAULT_ENV_STRIP_PREFIXES = [WEB_ENV_PREFIX, AGENT_ENV_PREFIX] as const;

export const DANGEROUS_EXTRA_ENV_KEYS: ReadonlySet<string> = new Set([
  'PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'BUN_OPTIONS',
  'BASH_ENV',
  'ENV',
  'IFS',
]);

/** Launch env owned by the participant's worktree lease. */
export function leaseLaunchEnv(lease: { readonly port?: number } | undefined): Record<string, string> {
  return lease?.port === undefined ? {} : { PORT: String(lease.port) };
}

export interface AgentEnvIdentity {
  readonly id: string;
  readonly rootId: string;
  readonly role: string;
  readonly parentId: string | null;
  readonly depth: number;
}

export interface BuildAgentEnvOptions {
  readonly participant: AgentEnvIdentity;
  readonly token?: string;
  readonly endpoint?: string;
  readonly stateDir?: string;
}

export function buildAgentEnv(opts: BuildAgentEnvOptions): Record<string, string> {
  const { participant, token, endpoint, stateDir } = opts;
  return {
    [AGENT_ENV_KEYS.id]: participant.id,
    [AGENT_ENV_KEYS.root]: participant.rootId,
    [AGENT_ENV_KEYS.role]: participant.role,
    ...(participant.parentId !== null ? { [AGENT_ENV_KEYS.parent]: participant.parentId } : {}),
    [AGENT_ENV_KEYS.depth]: String(participant.depth),
    ...(token !== undefined ? { [AGENT_ENV_KEYS.token]: token } : {}),
    ...(endpoint !== undefined && endpoint !== '' ? { [AGENT_ENV_KEYS.endpoint]: endpoint } : {}),
    ...(stateDir !== undefined && stateDir !== '' ? { [AGENT_ENV_KEYS.stateDir]: stateDir } : {}),
  };
}

export interface ChildEnvSanitizePolicy {
  /** Env prefixes stripped from the host base env and extra env overrides. */
  readonly stripPrefixes?: readonly string[];
  /** Extra keys rejected from caller-supplied overrides (matched case-insensitively). */
  readonly deniedExtraKeys?: ReadonlySet<string>;
}

/** Strip `DIRIJEN_WEB_*` secrets and overwrite `DIRIJEN_AGENT_*` with child-scoped values. */
export function sanitizeChildEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  agentEnv: Readonly<Record<string, string>>,
  extraEnv?: Readonly<Record<string, string>>,
  policy: ChildEnvSanitizePolicy = {},
): Record<string, string> {
  const stripPrefixes = policy.stripPrefixes ?? DEFAULT_ENV_STRIP_PREFIXES;
  const deniedExtraKeys = policy.deniedExtraKeys ?? DANGEROUS_EXTRA_ENV_KEYS;
  const shouldStrip = (key: string): boolean => stripPrefixes.some((prefix) => key.startsWith(prefix));
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (shouldStrip(key)) continue;
    clean[key] = value;
  }
  if (extraEnv !== undefined) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (shouldStrip(key)) continue;
      if (deniedExtraKeys.has(key.toUpperCase())) continue;
      clean[key] = value;
    }
  }
  for (const [key, value] of Object.entries(agentEnv)) {
    clean[key] = value;
  }
  return clean;
}
