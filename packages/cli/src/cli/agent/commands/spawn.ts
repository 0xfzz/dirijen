/**
 * `dirijen agent spawn` command.
 */

import type { CoordMessage, Participant, WaitResult } from '@dirijen/coordination';
import { CLI_AGENT_DEFAULTS, CLI_DEFAULTS, CLI_ENV_KEYS } from '../../config.ts';
import { parseCount, printJson } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import {
  clientFor,
  isParticipantEnv,
  parseJsonObjectFlag,
  parseListFlag,
  parseTimeoutMs,
  pendingAskForParticipant,
} from '../helpers.ts';

export const spawnCmd: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const profileId = ctx.args.flag('profile');
  const forCaps = parseListFlag(ctx, 'for');
  const adapterId = ctx.args.flag('adapter');
  const model = ctx.args.flag('model');
  const maxCostTier = ctx.args.flag('max-cost');
  const maxChildCostTier = ctx.args.flag('max-child-cost');
  const role = ctx.args.flag('role');
  const name = ctx.args.flag('name');
  const rootId = ctx.args.flag('root');
  const parentId = ctx.args.flag('parent');
  const parentSessionId =
    parentId === undefined && !isParticipantEnv(ctx.env) ? ctx.env['DIRIJEN_SESSION_ID'] : undefined;
  const effort = ctx.args.flag('effort');
  const permissionMode = ctx.args.flag('permission');
  const workspaceMode = ctx.args.flag('workspace') ?? CLI_AGENT_DEFAULTS.workspaceMode;
  const includeDirty = ctx.args.has('include-dirty');
  const allowSpawn = ctx.args.has('allow-spawn');
  const explicitSettle = ctx.args.has('explicit-settle');
  const wakeParent = ctx.args.has('wake-parent');
  const cwd = ctx.args.flag('cwd') ?? ctx.cwd;
  const excludeProfiles = parseListFlag(ctx, 'exclude');
  const idempotencyKey = ctx.args.flag('idempotency-key');
  const meta = parseJsonObjectFlag(ctx, 'meta');
  const maxTurns = parseCount('max-turns', ctx.args.flag('max-turns'));
  const maxConcurrent = parseCount('max-concurrent', ctx.args.flag('max-concurrent'));
  const maxDepth = parseCount('max-depth', ctx.args.flag('max-depth'));
  const turnTimeoutSeconds = parseCount('turn-timeout', ctx.args.flag('turn-timeout'));
  const baseRef = ctx.args.flag('base-ref');
  const fromParticipantId = ctx.args.flag('from-participant');
  const dependsOn = parseListFlag(ctx, 'depends-on');
  const onDepFailure = ctx.args.flag('on-dep-failure');
  const inspectParticipantIds = parseListFlag(ctx, 'inspect');

  const deferPrompt = ctx.args.has('defer');
  let brief = ctx.args.flag('task') ?? '';
  if (ctx.args.has('task-stdin')) {
    brief = ctx.readStdin();
  }
  if (!role || (!deferPrompt && brief.trim() === '')) {
    throw new Error(
      'usage: dirijen agent spawn (--profile <id> | --for <caps> | --adapter <id> --model <id>) --role <label> [--task "<brief>"] [--defer]',
    );
  }

  const scopes = allowSpawn
    ? [
        'spawn',
        'message',
        'inbox',
        'report',
        'cancel-self',
        'cancel-child',
        'journal-read',
        'workspace-diff',
        'workspace-integrate',
      ]
    : undefined;
  const caps: Record<string, unknown> = {
    ...(maxChildCostTier !== undefined ? { maxCostTier: maxChildCostTier } : {}),
    ...(maxTurns !== undefined ? { maxTurnsPerParticipant: maxTurns } : {}),
    ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(turnTimeoutSeconds !== undefined ? { turnTimeoutMs: turnTimeoutSeconds * 1000 } : {}),
  };

  const participant = await client.call<Participant>('participants.spawn', {
    ...(profileId !== undefined ? { profileId } : {}),
    ...(forCaps !== undefined
      ? {
          match: {
            capabilities: forCaps,
            ...(maxCostTier !== undefined ? { maxCostTier } : {}),
            ...(excludeProfiles !== undefined ? { excludeProfiles } : {}),
          },
        }
      : {}),
    ...(adapterId !== undefined ? { adapterId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(maxCostTier !== undefined ? { maxCostTier } : {}),
    cwd,
    role,
    ...(name !== undefined ? { name } : {}),
    brief,
    ...(deferPrompt ? { deferPrompt: true } : {}),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    workspaceMode,
    includeDirty,
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(fromParticipantId !== undefined ? { fromParticipantId } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(onDepFailure !== undefined ? { onDepFailure } : {}),
    ...(inspectParticipantIds !== undefined ? { inspectParticipantIds } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
    ...(Object.keys(caps).length > 0 ? { caps } : {}),
    autoSettle: explicitSettle ? 'explicit_only' : 'on_turn_end',
    ...(wakeParent ? { wakeParentOnEvent: true } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(meta !== undefined ? { meta } : {}),
  });

  if (ctx.args.has('wait')) {
    const timeoutMs = parseTimeoutMs(ctx, CLI_DEFAULTS.waitTimeoutSeconds, CLI_ENV_KEYS.waitTimeoutSeconds);
    await client.call<WaitResult>('wait', {
      afterSeq: 0,
      rootId: participant.rootId,
      types: ['participant.settled'],
      subjectId: participant.id,
      timeoutMs,
    });
    const latest = await client.call<{
      participants: Participant[];
      pendingQuestions?: CoordMessage[];
    }>('coord.status', {
      rootId: participant.rootId,
    });
    const settled = latest.participants.find((p) => p.id === participant.id) ?? participant;
    const pendingAsk = pendingAskForParticipant(settled, latest.pendingQuestions);
    if (ctx.args.has('json')) {
      return printJson(ctx, pendingAsk !== undefined ? { ...settled, pendingAsk } : settled);
    }
    ctx.out(
      `${settled.id} ${settled.state} ${settled.adapterId}:${settled.model ?? 'fixed'} ${settled.report?.summary ?? ''}`,
    );
    if (pendingAsk !== undefined) {
      ctx.out(`pending ${pendingAsk.kind} ${pendingAsk.messageId}: ${pendingAsk.body}`);
      if (pendingAsk.options !== undefined && pendingAsk.options.length > 0) {
        ctx.out(`options: ${pendingAsk.options.join(', ')}`);
      }
      if (pendingAsk.delegatedAllowed === false) {
        ctx.out('note: this escalation requires coordinator or human approval');
      }
      ctx.out(`reply: ${pendingAsk.replyCommand}`);
    }
    return;
  }

  if (ctx.args.has('json')) return printJson(ctx, participant);
  ctx.out(
    `spawned ${participant.id} address=${participant.address} model=${participant.adapterId}:${participant.model ?? 'fixed'} cost=${participant.costTier ?? 'standard'} state=${participant.state}`,
  );
};
