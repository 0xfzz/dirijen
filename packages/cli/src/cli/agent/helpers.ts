/**
 * Shared CLI helpers for the `dirijen agent` subcommands.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type {
  CoordClient,
  CoordErrorCode,
  CoordEvent,
  CoordMessage,
  Participant,
} from '@dirijen/coordination';
import {
  CoordError,
  createCoordClient,
  pingCoordHost,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';
import { errorMessage } from '@dirijen/protocol';
import type { CliContext } from '../commands.ts';

export function stateDirFor(ctx: CliContext): string {
  const flag = ctx.args.flag('state-dir')?.trim();
  if (flag !== undefined && flag !== '') return resolve(flag);
  const env = process.env['DIRIJEN_STATE_DIR']?.trim();
  if (env !== undefined && env !== '') return resolve(env);
  return resolve(homedir(), '.dirijen');
}

export function parseTimeoutMs(ctx: CliContext, fallbackSeconds: number): number {
  const raw = ctx.args.flag('timeout');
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

export function parseListFlag(ctx: CliContext, flag: string): string[] | undefined {
  const values = ctx.args
    .all(flag)
    .flatMap((item) => item.split(','))
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return values.length > 0 ? values : undefined;
}

export function parseJsonObjectFlag(ctx: CliContext, flag: string): Record<string, unknown> | undefined {
  const raw = ctx.args.flag(flag);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new CoordError('INVALID_STATE', `--${flag} must be valid JSON object: ${errorMessage(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CoordError('INVALID_STATE', `--${flag} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function restPositionals(ctx: CliContext, startIndex: number): string[] {
  const words: string[] = [];
  for (
    let index = startIndex, value = ctx.args.positional(index);
    value !== undefined;
    index += 1, value = ctx.args.positional(index)
  ) {
    words.push(value);
  }
  return words;
}

export function printJson(ctx: CliContext, value: unknown): void {
  ctx.out(JSON.stringify(value, null, 2));
}

export interface PendingAskSummary {
  readonly messageId: string;
  readonly kind: string;
  readonly body: string;
  readonly options?: readonly string[];
  readonly delegatedAllowed?: boolean;
  readonly replyCommand: string;
}

export function messageOptionPairs(message: CoordMessage): { readonly id: string; readonly label: string }[] {
  return (message.options ?? []).map((option) => {
    const colon = option.indexOf(':');
    if (colon > 0) {
      return { id: option.slice(0, colon).trim(), label: option.slice(colon + 1).trim() };
    }
    return { id: option.trim(), label: option.trim() };
  });
}

export function replyCommandFor(message: CoordMessage): string {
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

export function pendingAskSummary(message: CoordMessage): PendingAskSummary {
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
  participant: Participant,
  pendingQuestions: readonly CoordMessage[] | undefined,
): PendingAskSummary | undefined {
  const match = (pendingQuestions ?? []).find(
    (message) =>
      message.from === participant.address &&
      (message.kind === 'question' || message.kind === 'escalation') &&
      (message.status === 'pending' || message.status === 'delivered'),
  );
  return match !== undefined ? pendingAskSummary(match) : undefined;
}

export function printPendingAskHint(ctx: CliContext, message: CoordMessage): void {
  const summary = pendingAskSummary(message);
  if (summary.options !== undefined && summary.options.length > 0) {
    ctx.out(`  options: ${summary.options.join(', ')}`);
  }
  if (summary.delegatedAllowed === false) {
    ctx.out('  note: this escalation requires coordinator or human approval');
  }
  ctx.out(`  reply: ${summary.replyCommand}`);
}

export function printEventLine(ctx: CliContext, event: CoordEvent): void {
  const subject = event.subjectId !== undefined ? ` ${event.subjectId}` : '';
  ctx.out(`${event.seq} ${event.type}${subject} ${JSON.stringify(event.data)}`);
}

export function printMessageLine(ctx: CliContext, message: CoordMessage): void {
  ctx.out(`${message.id} ${message.kind} ${message.status} ${message.from} -> ${message.to} ${message.body}`);
  if (
    (message.kind === 'question' || message.kind === 'escalation') &&
    (message.status === 'pending' || message.status === 'delivered')
  ) {
    printPendingAskHint(ctx, message);
  }
}

export function inferTransport(endpoint: string): 'unix' | 'pipe' | 'tcp' {
  if (endpoint.startsWith('tcp://') || /^[^/]+:\d+$/.test(endpoint)) return 'tcp';
  return endpoint.startsWith('/') ? 'unix' : 'pipe';
}

export async function ensureCoordinatorHost(ctx: CliContext): Promise<void> {
  const stateDir = stateDirFor(ctx);
  if (await pingCoordHost(stateDir, 500)) return;
  const entry = process.argv[1];
  if (entry === undefined) {
    throw new Error('cannot auto-start coordination broker: CLI entry path is unknown');
  }
  const adapterArgs = ctx.args.all('adapter').flatMap((spec) => ['--adapter', spec]);
  const child = spawn(process.execPath, [entry, 'agent', '--state-dir', stateDir, ...adapterArgs, 'daemon'], {
    detached: true,
    stdio: 'ignore',
    cwd: process.cwd(),
    env: process.env,
  });
  child.unref();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise<void>((done) => {
      setTimeout(done, 30);
    });
    if (await pingCoordHost(stateDir, 300)) {
      return;
    }
  }
  throw new Error('timed out waiting for the coordination broker to start');
}

export async function clientFor(ctx: CliContext): Promise<CoordClient> {
  const envEndpoint = process.env['DIRIJEN_AGENT_ENDPOINT']?.trim();
  const envToken = process.env['DIRIJEN_AGENT_TOKEN']?.trim();
  if (envEndpoint !== undefined && envEndpoint !== '') {
    if (envToken === undefined || envToken === '') {
      throw new CoordError('UNAUTHORISED', 'DIRIJEN_AGENT_ENDPOINT is set without DIRIJEN_AGENT_TOKEN');
    }
    return createCoordClient({
      endpoint: envEndpoint,
      transport: inferTransport(envEndpoint),
      token: envToken,
    });
  }
  await ensureCoordinatorHost(ctx);
  const stateDir = stateDirFor(ctx);
  const descriptor = readCoordHostDescriptor(stateDir);
  const token = readCoordToken(stateDir);
  if (descriptor === null || token === null) {
    throw new CoordError(
      'UNAUTHORISED',
      'no coordination host is running',
      'Run `dirijen agent daemon` or start dirijen-web.',
    );
  }
  return createCoordClient({
    endpoint: descriptor.endpoint,
    transport: descriptor.transport,
    token,
  });
}

export const COORD_EXIT_CODE: Readonly<Record<CoordErrorCode, number>> = {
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

export function exitCodeFor(error: CoordError): number {
  return COORD_EXIT_CODE[error.code];
}

export type AgentCommand = (ctx: CliContext) => Promise<void>;

export function isParticipantEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env['DIRIJEN_AGENT_PARENT'] !== undefined) return true;
  const role = env['DIRIJEN_AGENT_ROLE'];
  return role !== undefined && role !== 'coordinator';
}
