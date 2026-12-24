/**
 * `dirijen agent guide` command.
 */

import { AGENT_HELP, COORDINATION_MENTIONS_GUIDE } from '../help.ts';
import type { AgentCommand } from '../helpers.ts';
import { guideRole } from '../rules.ts';

export const guide: AgentCommand = async (ctx) => {
  const requestedRole = ctx.args.flag('role');
  const role = guideRole(requestedRole, process.env);
  ctx.out(`role: ${role}`);
  ctx.out(AGENT_HELP);
  if (role === 'coordinator') {
    ctx.out('');
    ctx.out(COORDINATION_MENTIONS_GUIDE);
  }
};
