/**
 * Shared CLI helpers for the `dirijen agent` subcommands.
 */
import type { CoordClient, CoordEvent, CoordMessage } from '@dirijen/coordination';
import { CoordError } from '@dirijen/coordination';
import type { CliContext } from '../commands.ts';
import { resolveCliConfig, resolveCliTimeoutMs } from '../config.ts';
import { parseJsonObjectFlagValue } from '../parsing.ts';
import {
  type CoordErrorCodeLike,
  exitCodeFor as exitCodeForRule,
  isParticipantEnv as participantEnv,
  pendingAskSummary,
  planDaemonBootstrap,
  planEnvClient,
  planLocalClient,
  splitListValues,
} from './rules.ts';

export type { PendingAskSummary } from './rules.ts';
export {
  COORD_EXIT_CODE,
  guideRole,
  messageOptionPairs,
  pendingAskForParticipant,
  pendingAskSummary,
  replyCommandFor,
} from './rules.ts';

export function stateDirFor(ctx: CliContext): string {
  return resolveCliConfig({
    args: ctx.args,
    env: ctx.env,
    cwd: ctx.cwd,
    homeDir: ctx.homeDir,
  }).stateDir;
}

export function parseTimeoutMs(ctx: CliContext, fallbackSeconds: number, envKey?: string): number {
  return resolveCliTimeoutMs({
    flagRaw: ctx.args.flag('timeout'),
    env: ctx.env,
    fallbackSeconds,
    ...(envKey !== undefined ? { envKey } : {}),
  });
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
  const config = resolveCliConfig({
    args: ctx.args,
    env: ctx.env,
    cwd: ctx.cwd,
    homeDir: ctx.homeDir,
  });
  const stateDir = config.stateDir;
  const daemon = config.daemon;
  const plan = planDaemonBootstrap({
    pingOk: await ctx.coordHost.ping(stateDir, daemon.readyTimeoutMs),
    entryPath: ctx.entryPath,
    stateDir,
    adapterSpecs: ctx.args.all('adapter'),
    readyTimeoutMs: daemon.readyTimeoutMs,
    pollTimeoutMs: daemon.pollTimeoutMs,
    startAttempts: daemon.startAttempts,
    pollIntervalMs: daemon.pollIntervalMs,
  });
  if (plan.kind === 'ready') return;
  if (plan.kind === 'missing_entry') {
    throw new Error('cannot auto-start coordination broker: CLI entry path is unknown');
  }
  await ctx.spawnDaemon({
    execPath: ctx.execPath,
    argv: plan.argv,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  for (let attempt = 0; attempt < plan.attempts; attempt += 1) {
    await ctx.sleep(plan.pollMs);
    if (await ctx.coordHost.ping(stateDir, plan.pollTimeoutMs)) {
      return;
    }
  }
  throw new Error('timed out waiting for the coordination broker to start');
}

export async function clientFor(ctx: CliContext): Promise<CoordClient> {
  const envPlan = planEnvClient(ctx.env);
  if (envPlan.kind === 'invalid') {
    throw new CoordError('UNAUTHORISED', envPlan.message);
  }
  if (envPlan.kind === 'configured') {
    return ctx.coordClientFactory(envPlan.config);
  }
  await ensureCoordinatorHost(ctx);
  const stateDir = stateDirFor(ctx);
  const localPlan = planLocalClient(
    ctx.coordHost.readDescriptor(stateDir),
    ctx.coordHost.readToken(stateDir),
  );
  if (localPlan.kind === 'missing') {
    throw new CoordError(
      'UNAUTHORISED',
      'no coordination host is running',
      'Run `dirijen agent daemon` or start dirijen-web.',
    );
  }
  return ctx.coordClientFactory(localPlan.config);
}

export function exitCodeFor(error: CoordError): number {
  return exitCodeForRule({ code: error.code as CoordErrorCodeLike });
}

export type AgentCommand = (ctx: CliContext) => Promise<void>;

export function isParticipantEnv(env: Record<string, string | undefined>): boolean {
  return participantEnv(env);
}
