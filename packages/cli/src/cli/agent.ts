/**
 * `dirijen agent …` — the universal primitive surface over the P4 broker.
 *
 * Commands are a declarative descriptor registry (one verb per primitive
 * concept); the broker owns single-writer state and all coordination logic
 * stays in `@dirijen/coordination`.
 */

import { CoordError } from '@dirijen/coordination';
import { catalog } from './agent/commands/catalog.ts';
import { daemon } from './agent/commands/daemon.ts';
import { delegate } from './agent/commands/delegate.ts';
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
import {
  AGENT_COMMAND_SPECS,
  type AgentCommandName,
  type AgentDispatchDecision,
  agentDispatchDecision,
  buildCommandTable,
  buildDescriptorTable,
  type CommandDescriptor,
  lookupCommand,
} from './registry.ts';

export { AGENT_HELP, COORDINATION_MENTIONS_GUIDE };

const AGENT_HANDLERS: Readonly<Record<AgentCommandName, AgentCommand>> = {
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
  delegate,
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

/** Full agent descriptors: metadata from the pure registry + bound run handler. */
export const AGENT_COMMAND_DESCRIPTORS: readonly CommandDescriptor<AgentCommand>[] = AGENT_COMMAND_SPECS.map(
  (spec) => ({ ...spec, run: AGENT_HANDLERS[spec.name] }),
);

const AGENT_DESCRIPTOR_TABLE: Readonly<Record<string, CommandDescriptor<AgentCommand>>> =
  buildDescriptorTable(AGENT_COMMAND_DESCRIPTORS);

/** Backwards-compatible handler table derived from the descriptors. */
export const AGENT_COMMANDS: Readonly<Record<string, AgentCommand>> =
  buildCommandTable(AGENT_COMMAND_DESCRIPTORS);

export async function dispatchAgentCommand(ctx: CliContext): Promise<void> {
  if (ctx.args.has('help')) {
    ctx.out(AGENT_HELP);
    return;
  }
  const name = ctx.args.positional(0);
  const decision: AgentDispatchDecision = agentDispatchDecision(name);
  if (decision !== 'run') {
    if (decision === 'unknown_help') {
      ctx.out(`unknown agent subcommand '${name}'`);
    }
    ctx.out(AGENT_HELP);
    return;
  }
  const descriptor = lookupCommand(AGENT_DESCRIPTOR_TABLE, name);
  if (descriptor === undefined) return;
  try {
    await descriptor.run(ctx);
  } catch (error) {
    if (error instanceof CoordError) {
      ctx.stderr(`dirijen: ${error.message}\n`);
      ctx.setExitCode(exitCodeFor(error));
      return;
    }
    throw error;
  }
}
