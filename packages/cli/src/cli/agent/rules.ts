/**
 * Pure `dirijen agent` argument/formatting rules (sourced by
 * `cli/agent/helpers.ts` and `commands/guide.ts`): timeout/list flag parsing,
 * message option summaries, transport inference, exit-code mapping,
 * state-dir resolution, and role selection. Shared count/JSON parsers live in
 * `cli/parsing.ts`.
 */
import {
  resolveStateDir as resolvePlatformStateDir,
  STATE_DIR_ENV_KEY,
  splitListValues as splitPlatformListValues,
} from '@dirijen/platform/env';
import { CLI_DEFAULTS } from '../config.ts';

export { parseTimeoutMsRaw } from '../config.ts';

export interface MessageLike {
  readonly id: string;
  readonly kind: string;
  readonly body: string;
  readonly options?: readonly string[] | undefined;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface PendingMessageLike extends MessageLike {
  readonly from: string;
  readonly status: string;
}

export interface ParticipantLike {
  readonly address: string;
}

export interface PendingAskSummary {
  readonly messageId: string;
  readonly kind: string;
  readonly body: string;
  readonly options?: readonly string[];
  readonly delegatedAllowed?: boolean;
  readonly replyCommand: string;
}

export type CoordErrorCodeLike =
  | 'UNAUTHORISED'
  | 'LEASE_REVOKED'
  | 'MAX_DEPTH_EXCEEDED'
  | 'CAP_EXCEEDED'
  | 'BUDGET_EXCEEDED'
  | 'COST_TIER_EXCEEDED'
  | 'MODEL_NOT_CATALOGED'
  | 'WORKTREE_CONFLICT'
  | 'COMMIT_REJECTED'
  | 'TARGET_IN_OTHER_RUN'
  | 'VERSION_CONFLICT'
  | 'INVALID_STATE'
  | 'MODEL_REQUIRED'
  | 'MODEL_NOT_FOUND'
  | 'CATALOG_NO_MATCH'
  | 'PARTICIPANT_NOT_FOUND'
  | 'MESSAGE_NOT_FOUND'
  | 'WORKTREE_UNAVAILABLE';

export function splitListValues(values: readonly string[]): string[] | undefined {
  const parsed = splitPlatformListValues(values, { dedupe: false });
  return parsed.length > 0 ? parsed : undefined;
}

export function messageOptionPairs(message: MessageLike): { readonly id: string; readonly label: string }[] {
  return (message.options ?? []).map((option) => {
    const colon = option.indexOf(':');
    if (colon > 0) {
      return { id: option.slice(0, colon).trim(), label: option.slice(colon + 1).trim() };
    }
    return { id: option.trim(), label: option.trim() };
  });
}

export function replyCommandFor(message: MessageLike): string {
  const pairs = messageOptionPairs(message);
  if (message.kind === 'escalation') {
    const attentionKind = message.meta?.['attentionKind'];
    if (attentionKind === 'question' && pairs.length === 0) {
      return `dirijen agent reply ${message.id} --answer "<your answer>"`;
    }
    if (pairs.length > 0) {
      return `dirijen agent reply ${message.id} --option <${pairs.map((pair) => pair.id).join('|')}>`;
    }
    return `dirijen agent reply ${message.id} --answer "<your answer>"`;
  }
  return `dirijen agent reply ${message.id} --answer "<your answer>"`;
}

export function pendingAskSummary(message: MessageLike): PendingAskSummary {
  const pairs = messageOptionPairs(message);
  const delegatedAllowed =
    typeof message.meta?.['delegatedAllowed'] === 'boolean'
      ? (message.meta['delegatedAllowed'] as boolean)
      : undefined;
  return {
    messageId: message.id,
    kind: message.kind,
    body: message.body,
    ...(pairs.length > 0
      ? { options: pairs.map((pair) => (pair.id === pair.label ? pair.id : `${pair.id}: ${pair.label}`)) }
      : {}),
    ...(delegatedAllowed !== undefined ? { delegatedAllowed } : {}),
    replyCommand: replyCommandFor(message),
  };
}

export function pendingAskForParticipant(
  participant: ParticipantLike,
  pendingQuestions: readonly PendingMessageLike[] | undefined,
): PendingAskSummary | undefined {
  const match = (pendingQuestions ?? []).find(
    (message) =>
      message.from === participant.address &&
      (message.kind === 'question' || message.kind === 'escalation') &&
      (message.status === 'pending' || message.status === 'delivered'),
  );
  return match !== undefined ? pendingAskSummary(match) : undefined;
}

export function inferTransport(endpoint: string): 'unix' | 'pipe' | 'tcp' {
  if (endpoint.startsWith('tcp://') || /^[^/]+:\d+$/.test(endpoint)) return 'tcp';
  return endpoint.startsWith('/') ? 'unix' : 'pipe';
}

export const COORD_EXIT_CODE: Readonly<Record<CoordErrorCodeLike, number>> = {
  UNAUTHORISED: 4,
  LEASE_REVOKED: 4,
  MAX_DEPTH_EXCEEDED: 4,
  CAP_EXCEEDED: 4,
  BUDGET_EXCEEDED: 4,
  COST_TIER_EXCEEDED: 4,
  MODEL_NOT_CATALOGED: 4,
  WORKTREE_CONFLICT: 5,
  COMMIT_REJECTED: 5,
  TARGET_IN_OTHER_RUN: 5,
  VERSION_CONFLICT: 5,
  INVALID_STATE: 2,
  MODEL_REQUIRED: 2,
  MODEL_NOT_FOUND: 2,
  CATALOG_NO_MATCH: 2,
  PARTICIPANT_NOT_FOUND: 2,
  MESSAGE_NOT_FOUND: 2,
  WORKTREE_UNAVAILABLE: 2,
};

export function exitCodeFor(error: { readonly code: CoordErrorCodeLike }): number {
  return COORD_EXIT_CODE[error.code];
}

export function isParticipantEnv(env: Record<string, string | undefined>): boolean {
  if (env['DIRIJEN_AGENT_PARENT'] !== undefined) return true;
  const role = env['DIRIJEN_AGENT_ROLE'];
  return role !== undefined && role !== 'coordinator';
}

export function guideRole(
  requestedRole: string | undefined,
  env: Record<string, string | undefined>,
): string {
  return requestedRole ?? (isParticipantEnv(env) ? 'participant' : 'coordinator');
}

export function resolveStateDir(
  flagRaw: string | undefined,
  envDirRaw: string | undefined,
  homeDir: string,
  baseDir?: string,
): string {
  return resolvePlatformStateDir({
    flag: flagRaw,
    env: envDirRaw === undefined ? {} : { [STATE_DIR_ENV_KEY]: envDirRaw },
    homeDir,
    ...(baseDir !== undefined ? { cwd: baseDir } : {}),
  });
}

export interface EnvClientConfig {
  readonly endpoint: string;
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly token: string;
}

export type EnvClientPlan =
  | { readonly kind: 'local' }
  | { readonly kind: 'configured'; readonly config: EnvClientConfig }
  | { readonly kind: 'invalid'; readonly message: string };

/**
 * Resolve explicit broker endpoint auth from the environment.
 * `DIRIJEN_AGENT_ENDPOINT` requires `DIRIJEN_AGENT_TOKEN`; a blank/missing
 * endpoint falls back to local descriptor/token discovery.
 */
export function planEnvClient(env: Record<string, string | undefined>): EnvClientPlan {
  const endpoint = env['DIRIJEN_AGENT_ENDPOINT']?.trim();
  const token = env['DIRIJEN_AGENT_TOKEN']?.trim();
  if (endpoint === undefined || endpoint === '') return { kind: 'local' };
  if (token === undefined || token === '') {
    return {
      kind: 'invalid',
      message: 'DIRIJEN_AGENT_ENDPOINT is set without DIRIJEN_AGENT_TOKEN',
    };
  }
  return {
    kind: 'configured',
    config: { endpoint, transport: inferTransport(endpoint), token },
  };
}

export interface LocalHostDescriptorLike {
  readonly endpoint: string;
  readonly transport: 'unix' | 'pipe' | 'tcp';
}

export type LocalClientPlan =
  | { readonly kind: 'missing' }
  | { readonly kind: 'configured'; readonly config: EnvClientConfig };

/** Resolve the local descriptor/token pair into a broker client config. */
export function planLocalClient(
  descriptor: LocalHostDescriptorLike | null,
  token: string | null,
): LocalClientPlan {
  if (descriptor === null || token === null) return { kind: 'missing' };
  return {
    kind: 'configured',
    config: { endpoint: descriptor.endpoint, transport: descriptor.transport, token },
  };
}

/** Auto-start daemon readiness probe timeouts and polling bounds. */
export const COORD_HOST_READY_TIMEOUT_MS = CLI_DEFAULTS.daemonReadyTimeoutMs;
export const COORD_HOST_POLL_TIMEOUT_MS = CLI_DEFAULTS.daemonPollTimeoutMs;
export const COORD_HOST_START_ATTEMPTS = CLI_DEFAULTS.daemonStartAttempts;
export const COORD_HOST_POLL_INTERVAL_MS = CLI_DEFAULTS.daemonPollIntervalMs;

export function daemonSpawnArgv(
  entryPath: string,
  stateDir: string,
  adapterSpecs: readonly string[],
): string[] {
  const adapterArgs = adapterSpecs.flatMap((spec) => ['--adapter', spec]);
  return [entryPath, 'agent', '--state-dir', stateDir, ...adapterArgs, 'daemon'];
}

export type DaemonBootstrapPlan =
  | { readonly kind: 'ready' }
  | { readonly kind: 'missing_entry' }
  | {
      readonly kind: 'spawn';
      readonly argv: readonly string[];
      readonly attempts: number;
      readonly pollMs: number;
      readonly pollTimeoutMs: number;
      readonly readyTimeoutMs: number;
    };

/** Plan whether the coordinator host needs auto-starting and how to spawn it. */
export function planDaemonBootstrap(input: {
  readonly pingOk: boolean;
  readonly entryPath: string | undefined;
  readonly stateDir: string;
  readonly adapterSpecs: readonly string[];
  readonly readyTimeoutMs?: number | undefined;
  readonly pollTimeoutMs?: number | undefined;
  readonly startAttempts?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
}): DaemonBootstrapPlan {
  if (input.pingOk) return { kind: 'ready' };
  if (input.entryPath === undefined) return { kind: 'missing_entry' };
  return {
    kind: 'spawn',
    argv: daemonSpawnArgv(input.entryPath, input.stateDir, input.adapterSpecs),
    attempts: input.startAttempts ?? COORD_HOST_START_ATTEMPTS,
    pollMs: input.pollIntervalMs ?? COORD_HOST_POLL_INTERVAL_MS,
    pollTimeoutMs: input.pollTimeoutMs ?? COORD_HOST_POLL_TIMEOUT_MS,
    readyTimeoutMs: input.readyTimeoutMs ?? COORD_HOST_READY_TIMEOUT_MS,
  };
}
