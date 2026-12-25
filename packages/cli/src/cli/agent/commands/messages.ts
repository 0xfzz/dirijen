/**
 * `dirijen agent send|ask|reply|inbox|channel` commands.
 */
import { type CoordMessage, channelAddress } from '@dirijen/coordination';
import { CLI_AGENT_DEFAULTS, CLI_DEFAULTS, CLI_ENV_KEYS } from '../../config.ts';
import { parseCount, printJson, restPositionals } from '../../parsing.ts';
import type { AgentCommand } from '../helpers.ts';
import {
  clientFor,
  parseJsonObjectFlag,
  parseListFlag,
  parseTimeoutMs,
  printMessageLine,
} from '../helpers.ts';

export const send: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const toFlag = ctx.args.flag('to');
  const words = restPositionals(ctx.args, 1);
  const to = toFlag ?? words[0];
  const body = (toFlag !== undefined ? words : words.slice(1)).join(' ');
  if (to === undefined || body.trim() === '') {
    throw new Error('usage: dirijen agent send [<to>] "<text>"');
  }
  const kind = ctx.args.flag('kind') ?? CLI_AGENT_DEFAULTS.messageKind;
  const threadId = ctx.args.flag('thread');
  const options = parseListFlag(ctx, 'options');
  const wake = !ctx.args.has('no-wake');
  const onBusy = ctx.args.has('steer') ? 'steer' : 'queue';
  const idempotencyKey = ctx.args.flag('idempotency-key');
  const meta = parseJsonObjectFlag(ctx, 'meta');
  const message = await client.call<CoordMessage>('messages.send', {
    to,
    kind,
    body,
    wake,
    onBusy,
    ...(threadId !== undefined ? { threadId } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(meta !== undefined ? { meta } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, message);
  ctx.out(`sent ${message.id}`);
};

export const ask: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const question = restPositionals(ctx.args, 1).join(' ');
  if (question.trim() === '') throw new Error('usage: dirijen agent ask "<question>"');
  const to = ctx.args.flag('to') ?? 'parent';
  const options = parseListFlag(ctx, 'options');
  const threadId = ctx.args.flag('thread');
  const message = await client.call<CoordMessage>('messages.send', {
    to,
    kind: 'question',
    body: question,
    ...(options !== undefined ? { options } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
  });
  if (ctx.args.has('no-wait')) {
    if (ctx.args.has('json')) return printJson(ctx, message);
    return ctx.out(`asked ${message.id}`);
  }
  const timeoutMs = parseTimeoutMs(ctx, CLI_DEFAULTS.askTimeoutSeconds, CLI_ENV_KEYS.askTimeoutSeconds);
  const answer = await client.call<CoordMessage | null>('messages.wait', {
    kind: ['answer'],
    replyToId: message.id,
    timeoutMs,
  });
  if (answer === null) {
    if (ctx.args.has('json')) printJson(ctx, null);
    ctx.setExitCode(3);
    return;
  }
  if (ctx.args.has('json')) return printJson(ctx, answer);
  const answerText = answer.answer ?? answer.body;
  ctx.out(`ANSWER: ${answerText}`);
  if (answer.body !== answerText) ctx.out(`DETAIL: ${answer.body}`);
};

export const reply: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const messageId = ctx.args.positional(1);
  const answer = ctx.args.flag('answer');
  const option = ctx.args.flag('option');
  if (messageId === undefined || (answer === undefined && option === undefined)) {
    throw new Error('usage: dirijen agent reply <messageId> (--answer "<text>" | --option <id>)');
  }
  const detail = ctx.args.flag('detail');
  const message = await client.call<CoordMessage>('messages.reply', {
    messageId,
    ...(answer !== undefined ? { answer } : {}),
    ...(option !== undefined ? { option } : {}),
    ...(detail !== undefined ? { detail } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, message);
  ctx.out(`replied ${message.replyToId ?? message.id}`);
};

export const inbox: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const threadId = ctx.args.flag('thread');
  if (ctx.args.has('wait')) {
    const timeoutMs = parseTimeoutMs(ctx, CLI_DEFAULTS.askTimeoutSeconds, CLI_ENV_KEYS.askTimeoutSeconds);
    const message = await client.call<CoordMessage | null>('messages.wait', {
      ...(threadId !== undefined ? { threadId } : {}),
      timeoutMs,
    });
    if (message === null) {
      if (ctx.args.has('json')) printJson(ctx, null);
      ctx.setExitCode(3);
      return;
    }
    if (ctx.args.has('json')) return printJson(ctx, message);
    return printMessageLine(ctx, message);
  }
  const limit = parseCount('limit', ctx.args.flag('limit'));
  const unread = ctx.args.has('unread');
  const messages = await client.call<CoordMessage[]>('messages.inbox', {
    ...(unread ? { status: ['pending'], markDelivered: !ctx.args.has('no-ack') } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, messages);
  for (const message of messages) printMessageLine(ctx, message);
};

export const channel: AgentCommand = async (ctx) => {
  const client = await clientFor(ctx);
  const sub = ctx.args.positional(1) ?? 'read';
  const name = ctx.args.positional(2);
  if (!name) {
    throw new Error('usage: dirijen agent channel <post|read> <channel-name> ...');
  }
  const to = channelAddress(name);
  const threadId = ctx.args.flag('thread');

  if (sub === 'post') {
    const body = restPositionals(ctx.args, 3).join(' ');
    if (body.trim() === '') {
      throw new Error('usage: dirijen agent channel post <name> "<text>"');
    }
    const kind = ctx.args.flag('kind') ?? CLI_AGENT_DEFAULTS.channelKind;
    const meta = parseJsonObjectFlag(ctx, 'meta');
    const msg = await client.call<CoordMessage>('messages.send', {
      to,
      kind,
      body,
      wake: false,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
    if (ctx.args.has('json')) return printJson(ctx, msg);
    return ctx.out(`posted ${msg.id} -> ${to}`);
  }

  if (sub !== 'read') {
    throw new Error(`unknown channel subcommand '${sub}' (expected post|read)`);
  }
  const afterSeq = parseCount('after-seq', ctx.args.flag('after-seq'));
  if (ctx.args.has('wait')) {
    const timeoutMs = parseTimeoutMs(ctx, CLI_DEFAULTS.askTimeoutSeconds, CLI_ENV_KEYS.askTimeoutSeconds);
    const msg = await client.call<CoordMessage | null>('messages.wait', {
      to,
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      timeoutMs,
    });
    if (msg === null) {
      if (ctx.args.has('json')) printJson(ctx, null);
      ctx.setExitCode(3);
      return;
    }
    if (ctx.args.has('json')) return printJson(ctx, msg);
    return printMessageLine(ctx, msg);
  }

  const limit = parseCount('limit', ctx.args.flag('limit'));
  const messages = await client.call<CoordMessage[]>('messages.inbox', {
    to,
    ...(afterSeq !== undefined ? { afterSeq } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  if (ctx.args.has('json')) return printJson(ctx, messages);
  for (const m of messages) printMessageLine(ctx, m);
};
