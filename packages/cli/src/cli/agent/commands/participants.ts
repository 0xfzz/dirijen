/**
 * `dirijen agent attach|cancel|progress|report|status|diff|integrate` commands.
 */
import type { CoordMessage, Participant, ParticipantArtifact } from '@dirijen/coordination';
import { printJson, restPositionals } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import { clientFor, isParticipantEnv, printPendingAskHint } from '../helpers.ts';

export const attach: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sessionId = ctx.args.positional(1);
  const role = ctx.args.flag('role') ?? (sessionId === undefined ? 'coordinator' : 'participant');
  const name = ctx.args.flag('name');
  const rootId = ctx.args.flag('root');
  const parentId = ctx.args.flag('parent');
  const parentSessionId =
    parentId === undefined && !isParticipantEnv(ctx.env) ? ctx.env['DIRIJEN_SESSION_ID'] : undefined;
  const cwd = ctx.args.flag('cwd') ?? ctx.cwd;
  const explicitSettle = ctx.args.has('explicit-settle');

  const participant = await client.call<Participant>('participants.attach', {
    ...(sessionId !== undefined ? { sessionId } : {}),
    cwd,
    role,
    ...(name !== undefined ? { name } : {}),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(explicitSettle ? { autoSettle: 'explicit_only' } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, participant);
  ctx.out(`attached ${participant.id} root=${participant.rootId} address=${participant.address}`);
};

export const cancel: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  if (!participantId) throw new Error('usage: dirijen agent cancel <participantId|name> [--cascade]');
  const reason = ctx.args.flag('reason');
  const cascade = ctx.args.has('cascade');
  const updated = await client.call<Participant>('participants.cancel', {
    participantId,
    ...(reason !== undefined ? { reason } : {}),
    cascade,
  });
  if (ctx.args.has('json')) return printJson(ctx, updated);
  ctx.out(`cancelled ${updated.id} state=${updated.state}`);
};

export const progress: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const body = restPositionals(ctx.args, 1).join(' ');
  if (body.trim() === '') throw new Error('usage: dirijen agent progress "<one-line>"');
  const msg = await client.call<CoordMessage>('participants.progress', { body });
  if (ctx.args.has('json')) return printJson(ctx, msg);
  ctx.out(`progress ${msg.id}`);
};

export const report: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const outcome = ctx.args.flag('outcome');
  const summary = ctx.args.flag('summary');
  if (!outcome || !summary) {
    throw new Error('usage: dirijen agent report --outcome succeeded|failed|blocked --summary "<result>"');
  }
  const artifactFlags = ctx.args.all('artifact');
  const artifacts: ParticipantArtifact[] = [];
  for (const raw of artifactFlags) {
    const eq = raw.indexOf('=');
    if (eq <= 0 || raw.slice(0, eq).trim() === '' || raw.slice(eq + 1).trim() === '') {
      throw new Error(`invalid --artifact '${raw}' (expected label=path)`);
    }
    artifacts.push({ label: raw.slice(0, eq).trim(), path: raw.slice(eq + 1).trim() });
  }
  const participant = await client.call<Participant>('participants.report', {
    outcome,
    summary,
    ...(artifacts.length > 0 ? { artifacts } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, participant);
  ctx.out(`reported ${participant.id} state=${participant.state}`);
};

export const status: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const rootId = ctx.args.flag('root');
  const roleFilter = ctx.args.flag('role');
  const stateFilter = ctx.args.flag('state');
  const result = await client.call<{
    headSeq: number;
    participants: Participant[];
    pendingQuestions?: CoordMessage[];
  }>('coord.status', {
    ...(rootId !== undefined ? { rootId } : {}),
    ...(roleFilter !== undefined ? { role: roleFilter } : {}),
    ...(stateFilter !== undefined ? { state: stateFilter } : {}),
  });
  const filter = ctx.args.positional(1);
  const participants =
    filter !== undefined
      ? result.participants.filter((p) => p.id === filter || p.name === filter)
      : result.participants;
  if (ctx.args.has('json')) return printJson(ctx, { ...result, participants });
  const pendingCount = result.pendingQuestions?.length ?? 0;
  ctx.out(`headSeq: ${result.headSeq} pendingQuestions: ${pendingCount}`);
  for (const message of result.pendingQuestions ?? []) {
    ctx.out(`pending ${message.id} ${message.kind} ${message.from} -> ${message.to}: ${message.body}`);
    printPendingAskHint(ctx, message);
  }
  for (const p of participants) {
    const profilePart = p.profileId ? ` profile=${p.profileId}` : '';
    const modelPart = p.model !== null ? ` ${p.adapterId}:${p.model}` : '';
    const costPart = p.costTier ? ` cost=${p.costTier}` : '';
    const namePart = p.name ? ` (${p.name})` : '';
    const reportPart = p.report ? ` report=${p.report.outcome}:${p.report.summary}` : '';
    ctx.out(
      `${p.id}${namePart} ${p.role} ${p.state}${profilePart}${modelPart}${costPart} turns=${p.turnCount} ${p.address}${p.parentId !== null ? ` parent=${p.parentId}` : ''}${reportPart}`,
    );
  }
};

export const diff: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  if (!participantId) throw new Error('usage: dirijen agent diff <participantId|name> [--stat]');
  const stat = ctx.args.has('stat');
  const result = await client.call<{ stat: string; patch: string; untracked: readonly string[] }>(
    'workspace.diff',
    { participantId, stat },
  );
  if (ctx.args.has('json')) return printJson(ctx, result);
  if (result.stat) ctx.out(result.stat);
  if (!stat && result.patch) ctx.out(result.patch);
  if (result.untracked.length > 0) {
    ctx.out(`untracked: ${result.untracked.join(', ')}`);
  }
};

export const integrate: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const participantId = ctx.args.positional(1);
  const strategy = ctx.args.flag('strategy');
  if (!participantId || !strategy) {
    throw new Error(
      'usage: dirijen agent integrate <participantId|name> --strategy merge|patch|cherry-pick|discard',
    );
  }
  const result = await client.call<{ status: string; dryRun?: boolean; message?: string }>(
    'workspace.integrate',
    {
      participantId,
      strategy,
      dryRun: ctx.args.has('dry-run'),
      keepConflict: ctx.args.has('keep-conflict'),
      keepWorktree: ctx.args.has('keep-worktree'),
    },
  );
  if (ctx.args.has('json')) return printJson(ctx, result);
  ctx.out(
    `${result.status}${result.dryRun ? ' (dry-run)' : ''}${result.message ? `: ${result.message}` : ''}`,
  );
};
