/** Descriptor-generated `dirijen agent` help and delegation guide. */
import { renderCommandLines } from '../help-format.ts';
import { AGENT_COMMAND_SPECS, type CommandSpec } from '../registry.ts';

export function renderAgentHelp(specs: readonly CommandSpec[] = AGENT_COMMAND_SPECS): string {
  const lines = ['dirijen agent — coordination primitives', ''];
  for (const spec of specs) lines.push(...renderCommandLines(spec));
  return `${lines.join('\n')}\n`;
}

export const AGENT_HELP = renderAgentHelp(AGENT_COMMAND_SPECS);

export const COORDINATION_MENTIONS_GUIDE = `Delegation mention block (<dirijen_coordination_mentions>):

When a prompt contains <dirijen_coordination_mentions>...</dirijen_coordination_mentions>, the
user inserted delegation mentions from the composer. The web UI has not spawned
or attached anything yet. Prepare each entry with the CLI before relying on it:

  <dirijen_coordination_mentions note="...">
    <mention kind="spawn" ref="..." profile="..." adapter="..." model="..." cost="..." role="..." name="..." workspace="shared|isolated" include-dirty="..." effort="..." permission="..." max-cost="..." auto-settle="on_turn_end|explicit_only" />
    <mention kind="attach" ref="..." session="ses_..." adapter="..." role="..." name="..." auto-settle="on_turn_end|explicit_only" />
  </dirijen_coordination_mentions>

- spawn: verify with \`dirijen agent catalog --json\`, then
  \`dirijen agent spawn --profile <profile> --role "<role>" --name <name> [flags matching attributes] --defer --json\`
  (deferred spawn waits for your instruction; brief/task is optional).
- attach: \`dirijen agent attach <session> --role "<role>" --name <name> --json\`
  (idempotent; TARGET_IN_OTHER_RUN exits 5).
- Then control ready targets with \`dirijen agent send <name> "<instruction>"\`.
  You may finish your turn after dispatching: child questions, permission
  escalations, and settlements wake this session automatically. When woken,
  inspect \`dirijen agent status --json\` / \`inbox --unread --json\`, answer
  every pending question/escalation (permissions included) with
  \`dirijen agent reply <messageId> --option <id>\` (or \`--answer "<text>"\`),
  then finish again if nothing remains pending. Use
  \`dirijen agent wait --after-seq <n> --root <root> --types message.question,attention.escalated,participant.settled --timeout 300 --json\`
  only when intentionally waiting inside a turn; it interrupts on every
  \`message.question\` or \`attention.escalated\` in the run even with narrow
  filters. Never use shell \`sleep\` to wait for agents.
- Do not bypass catalog readiness, model binding, cost ceilings, frontier
  authorization, or caps; report exit 2/4/5 failures to the user.`;
