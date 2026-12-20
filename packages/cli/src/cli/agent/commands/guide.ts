/**
 * `dirijen agent guide` command.
 */

import { AGENT_HELP, COORDINATION_MENTIONS_GUIDE } from '../help.ts';
import type { AgentCommand } from '../helpers.ts';
import { isParticipantEnv } from '../helpers.ts';

export const guide: AgentCommand = async (ctx) => {
  const requestedRole = ctx.args.flag('role');
  const role = requestedRole ?? (isParticipantEnv() ? 'participant' : 'coordinator');
  ctx.out(`role: ${role}`);
  ctx.out(AGENT_HELP);
  if (role === 'coordinator') {
    ctx.out('');
    ctx.out(COORDINATION_MENTIONS_GUIDE);
  }
};
