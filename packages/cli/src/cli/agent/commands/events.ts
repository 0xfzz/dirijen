/**
 * `dirijen agent events|wait|event` commands.
 */
import type { CoordEvent, EventReadResult, WaitResult } from '@dirijen/coordination';
import type { AgentCommand } from '../helpers.ts';
import {
  clientFor,
  parseJsonObjectFlag,
  parseListFlag,
  parseNonNegativeInt,
  parseTimeoutMs,
  printEventLine,
  printJson,
} from '../helpers.ts';

export const events: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const afterSeq = parseNonNegativeInt(ctx.args.flag('after-seq'), 'after-seq');
  const rootId = ctx.args.flag('root');
  const types = parseListFlag(ctx, 'types');
  const subjectId = ctx.args.flag('subject');
  const limit = parseNonNegativeInt(ctx.args.flag('limit'), 'limit');
  const result = await client.call<EventReadResult>('events.read', {
    ...(afterSeq !== undefined ? { afterSeq } : {}),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, result);
  for (const event of result.events) printEventLine(ctx, event);
};

export const wait: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const afterSeq = parseNonNegativeInt(ctx.args.flag('after-seq'), 'after-seq') ?? 0;
  const envRoot = process.env['DIRIJEN_AGENT_ROOT']?.trim();
  const rootId = ctx.args.flag('root') ?? (envRoot !== undefined && envRoot !== '' ? envRoot : undefined);
  const types = parseListFlag(ctx, 'types');
  const subjectId = ctx.args.flag('subject');
  const subjectIds = parseListFlag(ctx, 'subjects');
  const mode = ctx.args.flag('mode');
  const timeoutMs = parseTimeoutMs(ctx, 300);
  const result = await client.call<WaitResult>('wait', {
    afterSeq,
    ...(rootId !== undefined ? { rootId } : {}),
    ...(types !== undefined ? { types } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    ...(subjectIds !== undefined ? { subjectIds } : {}),
    ...(mode !== undefined ? { mode } : {}),
    timeoutMs,
  });
  if (ctx.args.has('json')) {
    printJson(ctx, result);
  } else {
    for (const event of result.events) printEventLine(ctx, event);
    if (!result.settled) ctx.out('timeout');
  }
  if (!result.settled) process.exitCode = 3;
};

export const event: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1);
  if (sub !== 'emit') {
    throw new Error(
      "usage: dirijen agent event emit <recipe.type> [--data '<json>'] [--root <id>] [--subject <id>]",
    );
  }
  const type = ctx.args.positional(2);
  if (!type) {
    throw new Error("usage: dirijen agent event emit <recipe.type> [--data '<json>']");
  }
  const rootId = ctx.args.flag('root');
  const subjectId = ctx.args.flag('subject');
  const data = parseJsonObjectFlag(ctx, 'data') ?? {};
  const ev = await client.call<CoordEvent>('events.append', {
    type,
    ...(rootId !== undefined ? { rootId } : {}),
    ...(subjectId !== undefined ? { subjectId } : {}),
    data,
  });
  if (ctx.args.has('json')) return printJson(ctx, ev);
  printEventLine(ctx, ev);
};
