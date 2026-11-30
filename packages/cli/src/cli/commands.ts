/**
 * The CLI commands, as a table (Command pattern).
 *
 * Each command is one function over a `CliContext`, so adding one means adding an
 * entry — not growing a switch — and each is testable with a fake context. They
 * stay thin on purpose: parse, call interface B, print. Logic that is not here
 * belongs in core (rule R2, ch. 7 §7.4).
 */
import { ATTENTION_KINDS, type AttentionKind, type Dirijen, type DirijenOptions } from '@dirijen/core';
import { runConformance } from '../conformance/suite.ts';
import { runOnce } from '../run-once.ts';
import type { Args } from './args.ts';

export interface CliContext {
  args: Args;
  /** One line of output. */
  out(line: string): void;
  /** Open a runtime for the duration of `fn`, and always close it. */
  withRuntime(fn: (dirijen: Dirijen) => Promise<void>): Promise<void>;
  /** The wrappers loaded from `--adapter` / `DIRIJEN_ADAPTERS`. Core ships none. */
  wrappers?: Pick<DirijenOptions, 'adapters'>;
}

export type Command = (ctx: CliContext) => Promise<void>;

export const HELP = `dirijen — the Dirijen Protocol, from a terminal

  Core ships no harness. Load wrappers with --adapter <module> (repeatable) or
  DIRIJEN_ADAPTERS=<module>,<module>; each module default-exports an adapter, an
  exec spec, or an array of them.

  dirijen adapters                     list adapters and whether they are installed
  dirijen run <adapter> <prompt>       run one turn, print the reply
       --cwd <dir>  --model <m>  --permission <mode>  --json  --policy <file>
  dirijen models <adapter>             list the models an adapter offers
       --refresh  --json
  dirijen model <session> [<model>]    show, or select, a session's model
                                       (use 'default' to clear)
  dirijen sessions                     list sessions, blocked ones first
  dirijen read <id>                    print a session's transcript
  dirijen attention                    list requests waiting for a human
  dirijen answer <id> <req> <option>   answer a request by option id
  dirijen conformance <adapter>        run the contract checks (C1–C18)
  dirijen policy explain               show why an action would be allowed
       --agent <id> --kind <kind> --tool <t> --command <c>

Core opens no listeners. A UI is a client built on @dirijen/core.
`;

const printJson = (ctx: CliContext, value: unknown): void => ctx.out(JSON.stringify(value, null, 2));

/** A required positional, or a usage error. */
function required(ctx: CliContext, index: number, usage: string): string {
  const value = ctx.args.positional(index);
  if (!value) throw new Error(`usage: dirijen ${usage}`);
  return value;
}

const adapters: Command = (ctx) =>
  ctx.withRuntime(async (dirijen) => {
    const list = await dirijen.adapters.list();
    if (list.length === 0) {
      return ctx.out('no adapters loaded — core ships none; pass --adapter <module> or set DIRIJEN_ADAPTERS');
    }
    for (const adapter of list) {
      const detail = await dirijen.adapters.get(adapter.id);
      if (ctx.args.has('json')) {
        printJson(ctx, detail);
        continue;
      }
      const probe = detail.probe;
      const status = !probe
        ? '?'
        : probe.installed
          ? `installed ${probe.version}`
          : `missing: ${probe.reason}`;
      ctx.out(
        `${adapter.id.padEnd(10)} ${adapter.tier}  ask=${adapter.attention.structured ? 'yes' : 'no'}  ${status}`,
      );
    }
  });

const run: Command = async (ctx) => {
  const adapterId = ctx.args.positional(0);
  const prompt = ctx.args.positional(1);
  if (!adapterId || !prompt) throw new Error('usage: dirijen run <adapter> "<prompt>"');
  const result = await runOnce({
    ...ctx.wrappers,
    adapterId,
    cwd: ctx.args.flag('cwd') ?? process.cwd(),
    prompt,
    model: ctx.args.flag('model'),
    permissionMode: ctx.args.flag('permission'),
    policyFile: ctx.args.flag('policy'),
  });
  if (!ctx.args.has('json')) return ctx.out(result.text);
  printJson(ctx, {
    sessionId: result.sessionId,
    nativeId: result.nativeId,
    stopReason: result.stopReason,
    state: result.state,
    text: result.text,
  });
};

const models: Command = (ctx) => {
  const id = required(ctx, 0, 'models <adapter>');
  return ctx.withRuntime(async (dirijen) => {
    const info = await dirijen.adapters.get(id);
    const list = await dirijen.adapters.models(id, { refresh: ctx.args.has('refresh') });
    if (ctx.args.has('json')) return printJson(ctx, list);
    if (list.length === 0) {
      const selectable = info.models.selectable ? ' (any id its CLI accepts can still be selected)' : '';
      return ctx.out(
        info.models.listable
          ? `${id}: could not list models right now`
          : `${id}: does not declare how to list models${selectable}`,
      );
    }
    for (const model of list) {
      ctx.out(`${model.default ? '*' : ' '} ${model.id}${model.name ? `  ${model.name}` : ''}`);
    }
  });
};

const model: Command = (ctx) => {
  const id = required(ctx, 0, 'model <session> [<model>|default]');
  const next = ctx.args.positional(1);
  return ctx.withRuntime(async (dirijen) => {
    const session =
      next === undefined
        ? await dirijen.sessions.get(id)
        : await dirijen.sessions.setModel(id, next === 'default' ? null : next);
    ctx.out(`selected: ${session.model ?? '(harness default)'}`);
    if (session.activeModel) ctx.out(`last reported by the harness: ${session.activeModel}`);
  });
};

const sessions: Command = (ctx) =>
  ctx.withRuntime(async (dirijen) => {
    const list = await dirijen.sessions.list();
    if (list.length === 0) ctx.out('no sessions');
    for (const session of list) {
      const waiting = session.pendingAttention.length ? ` (${session.pendingAttention.length} waiting)` : '';
      ctx.out(
        `${session.id.padEnd(8)} ${session.state.padEnd(10)} ${session.adapterId.padEnd(10)} ${session.cwd}${waiting}`,
      );
    }
  });

const read: Command = (ctx) => {
  const id = required(ctx, 0, 'read <session-id>');
  return ctx.withRuntime(async (dirijen) => {
    const messages = await dirijen.sessions.messages(id);
    if (ctx.args.has('json')) return printJson(ctx, messages);
    for (const message of messages) {
      ctx.out(`[${message.role}${message.agentId ? `:${message.agentId}` : ''}]`);
      for (const block of message.blocks) {
        if (block.type === 'text') ctx.out(block.text);
        else if (block.type === 'tool_call') ctx.out(`  tool ${block.name}: ${block.status}`);
        else if (block.type === 'error') ctx.out(`  error: ${block.message}`);
        else ctx.out(`  [${block.type}]`);
      }
    }
  });
};

const attention: Command = (ctx) =>
  ctx.withRuntime(async (dirijen) => {
    const pending = await dirijen.attention.list();
    if (pending.length === 0) ctx.out('nothing is waiting for you');
    for (const request of pending) {
      ctx.out(`\n${request.id}  [${request.kind}]  session ${request.sessionId}`);
      ctx.out(`  ${request.title}`);
      if (request.detail) ctx.out(`  ${request.detail}`);
      for (const option of request.options ?? []) ctx.out(`    ${option.id.padEnd(14)} ${option.label}`);
    }
  });

const answer: Command = (ctx) => {
  const sessionId = ctx.args.positional(0);
  const requestId = ctx.args.positional(1);
  const optionId = ctx.args.positional(2);
  if (!sessionId || !requestId || !optionId) {
    throw new Error('usage: dirijen answer <session> <request> <option>');
  }
  return ctx.withRuntime(async (dirijen) => {
    const pending = await dirijen.attention.list({ sessionId });
    const request = pending.find((r) => r.id === requestId);
    if (!request) throw new Error(`no pending request '${requestId}'`);
    const acceptance = await dirijen.attention.answer(sessionId, requestId, request.generation, {
      type: 'selected',
      optionId,
    });
    ctx.out(String(acceptance));
  });
};

const conformance: Command = (ctx) => {
  const id = required(ctx, 0, 'conformance <adapter>');
  return ctx.withRuntime(async (dirijen) => {
    const results = await runConformance(dirijen, id);
    const skipped = results.filter((r) => r.skipped).length;
    const failures = results.filter((r) => !r.skipped && !r.pass).length;
    for (const result of results) {
      const mark = result.skipped ? 'skip' : result.pass ? 'ok  ' : 'FAIL';
      ctx.out(`${mark} ${result.id.padEnd(5)} ${result.name}`);
      if (result.detail && (result.skipped || !result.pass)) ctx.out(`        ${result.detail}`);
    }
    const ran = results.length - skipped;
    ctx.out(`\n${ran - failures}/${ran} passed${skipped > 0 ? `, ${skipped} skipped` : ''}`);
    if (failures > 0) process.exitCode = 1;
  });
};

const parseAttentionKind = (value: string | undefined): AttentionKind | undefined => {
  if (value === undefined) return undefined;
  if ((ATTENTION_KINDS as readonly string[]).includes(value)) return value as AttentionKind;
  throw new Error(`unknown attention kind '${value}' (expected: ${ATTENTION_KINDS.join(', ')})`);
};

const policy: Command = (ctx) => {
  if (ctx.args.positional(0) !== 'explain') return Promise.resolve(ctx.out(HELP));
  return ctx.withRuntime(async (dirijen) => {
    const decision = await dirijen.policy.explain({
      agent: ctx.args.flag('agent'),
      kind: parseAttentionKind(ctx.args.flag('kind')),
      tool: ctx.args.flag('tool'),
      command: ctx.args.flag('command'),
    });
    ctx.out(`${decision.action}  (${decision.reason})`);
  });
};

export const COMMANDS: Readonly<Record<string, Command>> = {
  adapters,
  run,
  models,
  model,
  sessions,
  read,
  attention,
  answer,
  conformance,
  policy,
};
