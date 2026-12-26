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
or attached anything yet. Prepare each entry with the Dirijen MCP tools before relying on it
(load the full protocol with \`skill_load({name:"dirijen-agent"})\`):

  <dirijen_coordination_mentions note="...">
    <mention kind="spawn" ref="..." profile="..." adapter="..." model="..." cost="..." role="..." name="..." workspace="shared|isolated" include-dirty="..." effort="..." permission="..." max-cost="..." auto-settle="on_turn_end|explicit_only" />
    <mention kind="attach" ref="..." session="ses_..." adapter="..." role="..." name="..." auto-settle="on_turn_end|explicit_only" />
  </dirijen_coordination_mentions>

- spawn: verify with \`agent_catalog({action:"list"})\` / \`agent_catalog({action:"recommend", capabilities:[...]})\`, then
  \`agent_spawn({profileId, cwd, role, name?, ...args matching attributes, deferPrompt:true})\`
  (deferred spawn waits for your instruction; brief/task is optional).
- attach: \`agent_attach({sessionId:"ses_...", role, name?})\`
  (idempotent; TARGET_IN_OTHER_RUN returns an error payload with nextStep).
- Then control ready targets with \`agent_send({to:"<name>", body:"<instruction>"})\`.
  You may finish your turn after dispatching: child questions, permission
  escalations, and settlements wake this session automatically. When woken,
  inspect \`agent_status({})\` / \`agent_inbox({status:["pending"]})\`, answer
  every pending question/escalation (permissions included) with
  \`agent_reply({messageId, option})\` (or \`agent_reply({messageId, answer:"<text>"})\`),
  then finish again if nothing remains pending. Use
  \`agent_wait({afterSeq, rootId, types:["message.question","attention.escalated","participant.settled"], timeoutMs:60000, mode:"any"})\`
  only when intentionally waiting inside a turn; it interrupts on every
  \`message.question\` or \`attention.escalated\` in the run even with narrow
  filters. Never use shell \`sleep\` to wait for agents.
- Server guardrails still enforce catalog readiness, model binding, cost ceilings,
  frontier authorization, and caps: follow any \`isError\` payload's \`nextStep\` /
  \`requiredTool\`. Report unresolved failures to the user.
- CLI fallback (only when MCP tools are unavailable): \`dirijen agent catalog --json\`,
  \`dirijen agent spawn --profile <profile> --role "<role>" --name <name> --defer --json\`,
  \`dirijen agent attach <session> --role "<role>" --json\`, \`dirijen agent send <name> "<instruction>"\`,
  \`dirijen agent status --json\`, \`dirijen agent inbox --unread --json\`,
  \`dirijen agent reply <messageId> --option <id>\` / \`--answer "<text>"\`, and
  \`dirijen agent wait --after-seq <n> --root <root> --types message.question,attention.escalated,participant.settled --timeout 300 --json\`.
  Exit 2/4/5 failures map to structured error codes; report them to the user.`;
