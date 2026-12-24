/**
 * Shared CLI helpers for the `dirijen agent` subcommands.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import type { CoordClient, CoordEvent, CoordMessage } from '@dirijen/coordination';
import {
  CoordError,
  createCoordClient,
  pingCoordHost,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';
import type { CliContext } from '../commands.ts';
import {
  type CoordErrorCodeLike,
  exitCodeFor as exitCodeForRule,
  inferTransport as inferTransportRule,
  parseJsonObjectFlagValue,
  parseTimeoutMsRaw,
  isParticipantEnv as participantEnv,
  pendingAskSummary,
  resolveStateDir,
  splitListValues,
} from './rules.ts';

export type { PendingAskSummary } from './rules.ts';
export {
  COORD_EXIT_CODE,
  guideRole,
  messageOptionPairs,
  parseNonNegativeInt,
  pendingAskForParticipant,
  pendingAskSummary,
  replyCommandFor,
} from './rules.ts';

export function stateDirFor(ctx: CliContext): string {
  return resolveStateDir(ctx.args.flag('state-dir'), process.env['DIRIJEN_STATE_DIR'], homedir());
}

export function parseTimeoutMs(ctx: CliContext, fallbackSeconds: number): number {
  return parseTimeoutMsRaw(ctx.args.flag('timeout'), fallbackSeconds);
}

export function parseListFlag(ctx: CliContext, flag: string): string[] | undefined {
  return splitListValues(ctx.args.all(flag));
}

export function parseJsonObjectFlag(ctx: CliContext, flag: string): Record<string, unknown> | undefined {
  const result = parseJsonObjectFlagValue(ctx.args.flag(flag), flag);
  if (result === undefined) return undefined;
  if (!result.ok) throw new CoordError('INVALID_STATE', result.error);
  return result.value;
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
      transport: inferTransportRule(envEndpoint),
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

export function exitCodeFor(error: CoordError): number {
  return exitCodeForRule({ code: error.code as CoordErrorCodeLike });
}

export type AgentCommand = (ctx: CliContext) => Promise<void>;

export function isParticipantEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return participantEnv(env);
}
