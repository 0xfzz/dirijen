/**
 * Pure `dirijen agent` argument/formatting rules (sourced by
 * `cli/agent/helpers.ts` and `commands/guide.ts`): timeout/count/list flag
 * parsing, JSON-object flag validation, message option summaries, transport
 * inference, exit-code mapping, state-dir resolution, and role selection.
 */
import { resolve } from 'node:path';
import { errorMessage } from '@dirijen/protocol';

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
  | 'COST_TIER_EXCEEDED'
  | 'MODEL_NOT_CATALOGED'
  | 'WORKTREE_CONFLICT'
  | 'TARGET_IN_OTHER_RUN'
  | 'VERSION_CONFLICT'
  | 'INVALID_STATE'
  | 'MODEL_REQUIRED'
  | 'MODEL_NOT_FOUND'
  | 'CATALOG_NO_MATCH'
  | 'PARTICIPANT_NOT_FOUND'
  | 'MESSAGE_NOT_FOUND'
  | 'WORKTREE_UNAVAILABLE';

export function parseTimeoutMsRaw(raw: string | undefined, fallbackSeconds: number): number {
  if (raw === undefined) return fallbackSeconds * 1000;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`--timeout must be a non-negative number of seconds (got '${raw}')`);
  }
  return Math.floor(seconds * 1000);
}

export function parseNonNegativeInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--${flag} must be a non-negative integer (got '${raw}')`);
  }
  return value;
}

export function splitListValues(values: readonly string[]): string[] | undefined {
  const parsed = values
    .flatMap((item) => item.split(','))
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return parsed.length > 0 ? parsed : undefined;
}

export type JsonObjectFlagParse =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

export function parseJsonObjectFlagValue(
  raw: string | undefined,
  flag: string,
): JsonObjectFlagParse | undefined {
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `--${flag} must be valid JSON object: ${errorMessage(error)}` };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: `--${flag} must be a JSON object` };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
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
  COST_TIER_EXCEEDED: 4,
  MODEL_NOT_CATALOGED: 4,
  WORKTREE_CONFLICT: 5,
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
): string {
  const flag = flagRaw?.trim();
  if (flag !== undefined && flag !== '') return resolve(flag);
  const env = envDirRaw?.trim();
  if (env !== undefined && env !== '') return resolve(env);
  return resolve(homeDir, '.dirijen');
}
