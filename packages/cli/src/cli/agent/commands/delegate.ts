/**
 * `dirijen agent delegate`: give a chat the person named its task.
 */
import { printJson } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import { clientFor } from '../helpers.ts';

export const delegate: AgentCommand = async (ctx) => {
  const to = ctx.args.flag('to');
  const brief = ctx.args.has('task-stdin') ? ctx.readStdin() : (ctx.args.flag('task') ?? '');
  if (!to || brief.trim() === '') {
    throw new Error('usage: dirijen agent delegate --to <sessionId> (--task "<brief>" | --task-stdin)');
  }
  const client = await clientFor(ctx);
  const result = await client.call<{ delegationId: string; to: string; state: string; error?: string }>(
    'delegations.handover',
    { to, brief },
  );
  if (ctx.args.has('json')) return printJson(ctx, result);
  ctx.out(`delegated ${result.delegationId} to=${result.to} state=${result.state}`);
  if (result.error !== undefined) ctx.out(result.error);
};
