/**
 * `dirijen agent …` — the universal primitive surface over the P4 broker.
 *
 * Commands are a declarative table (one verb per primitive concept); the
 * broker owns single-writer state and all coordination logic stays in
 * `@dirijen/coordination`.
 */

import { CoordError } from '@dirijen/coordination';
import { catalog } from './agent/commands/catalog.ts';
import { daemon } from './agent/commands/daemon.ts';
import { event, events, wait } from './agent/commands/events.ts';
import { guide } from './agent/commands/guide.ts';
import { ask, channel, inbox, reply, send } from './agent/commands/messages.ts';
import { attach, cancel, diff, integrate, progress, report, status } from './agent/commands/participants.ts';
import { run } from './agent/commands/runs.ts';
import { spawnCmd } from './agent/commands/spawn.ts';
import { state } from './agent/commands/state.ts';
import { AGENT_HELP, COORDINATION_MENTIONS_GUIDE } from './agent/help.ts';
import { type AgentCommand, exitCodeFor } from './agent/helpers.ts';
import type { CliContext } from './commands.ts';

export { AGENT_HELP, COORDINATION_MENTIONS_GUIDE };

export const AGENT_COMMANDS: Readonly<Record<string, AgentCommand>> = {
  guide,
  run,
  state,
  channel,
  catalog,
  spawn: spawnCmd,
  attach,
  cancel,
  progress,
  report,
  event,
  events,
  wait,
  send,
  ask,
  reply,
  inbox,
  status,
  diff,
  integrate,
  daemon,
};

export async function dispatchAgentCommand(ctx: CliContext): Promise<void> {
  const name = ctx.args.positional(0);
  if (name === undefined || name === 'help' || !Object.hasOwn(AGENT_COMMANDS, name)) {
    if (name !== undefined && name !== 'help') {
      ctx.out(`unknown agent subcommand '${name}'`);
    }
    ctx.out(AGENT_HELP);
    return;
  }
  const command = AGENT_COMMANDS[name];
  if (command === undefined) return;
  try {
    await command(ctx);
  } catch (error) {
    if (error instanceof CoordError) {
      process.stderr.write(`dirijen: ${error.message}\n`);
      process.exitCode = exitCodeFor(error);
      return;
    }
    throw error;
  }
}
