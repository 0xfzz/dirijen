/**
 * `dirijen agent run` command.
 */
import { type CoordRun, formatBudgetStatus, type RunBudgetStatus } from '@dirijen/coordination';
import { parseCount, printJson } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import { clientFor, parseJsonObjectFlag } from '../helpers.ts';

export const run: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'list';
  if (sub === 'create') {
    const cwd = ctx.args.flag('cwd') ?? ctx.cwd;
    const kind = ctx.args.flag('run-kind') ?? ctx.args.flag('kind');
    const title = ctx.args.flag('title');
    const meta = parseJsonObjectFlag(ctx, 'meta');
    const run = await client.call<CoordRun>('runs.create', {
      cwd,
      ...(kind !== undefined ? { kind } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, run);
    return ctx.out(`run ${run.id} cwd=${run.cwd}${run.kind ? ` kind=${run.kind}` : ''} state=${run.state}`);
  }
  if (sub === 'get') {
    const id = ctx.args.positional(2) ?? ctx.args.flag('root');
    const run = await client.call<(CoordRun & { budget?: RunBudgetStatus }) | null>(
      'runs.get',
      id !== undefined ? { id } : {},
    );
    if (ctx.args.has('json')) return printJson(ctx, run);
    if (!run) return ctx.out('run not found');
    ctx.out(`${run.id} state=${run.state} cwd=${run.cwd}${run.kind ? ` kind=${run.kind}` : ''}`);
    for (const line of run.budget ? formatBudgetStatus(run.budget) : []) ctx.out(line);
    return;
  }
  if (sub === 'close') {
    const id = ctx.args.positional(2) ?? ctx.args.flag('root');
    const state = ctx.args.flag('state') ?? 'completed';
    const run = await client.call<CoordRun>('runs.close', {
      ...(id !== undefined ? { id } : {}),
      state,
    });
    if (ctx.args.has('json')) return printJson(ctx, run);
    return ctx.out(`closed ${run.id} state=${run.state}`);
  }
  if (sub !== 'list') {
    throw new Error(`unknown run subcommand '${sub}' (expected create|get|close|list)`);
  }
  const cwd = ctx.args.flag('cwd');
  const kind = ctx.args.flag('run-kind') ?? ctx.args.flag('kind');
  const state = ctx.args.flag('state');
  const limit = parseCount('limit', ctx.args.flag('limit'));
  const runs = await client.call<CoordRun[]>('runs.list', {
    ...(cwd !== undefined ? { cwd } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, runs);
  for (const run of runs) {
    ctx.out(`${run.id} ${run.state} ${run.kind ?? 'run'} ${run.cwd}${run.title ? ` (${run.title})` : ''}`);
  }
};
