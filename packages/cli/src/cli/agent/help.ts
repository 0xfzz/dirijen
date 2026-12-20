export const AGENT_HELP = `dirijen agent — coordination primitives

  dirijen agent guide [--role coordinator|participant]
  dirijen agent run create [--cwd <dir>] [--run-kind <kind>] [--title "<t>"] [--meta '<json>'] [--json]
  dirijen agent run get [<rootId>] [--json]
  dirijen agent run list [--cwd <dir>] [--run-kind <kind>] [--state <state>] [--limit <n>] [--json]
  dirijen agent run close [<rootId>] [--state completed|failed|cancelled] [--json]
  dirijen agent catalog [--for <caps>] [--exclude <profile>] [--max-cost <tier>] [--all] [--discover] [--json]
  dirijen agent catalog set <profileId> --adapter <id> --model <id|none> --cost <tier> --capabilities <a,b> --good-for "<text>" [--scope db|user|workspace] [--json]
  dirijen agent catalog remove <profileId> [--scope db|user|workspace] [--json]
  dirijen agent spawn (--profile <id> | --for <caps> | --adapter <id> --model <id>) --role <label> [--task "<brief>"] [--defer] [--name <slug>] [--exclude <profiles>] [--max-cost <tier>] [--workspace shared|isolated|readonly] [--from-participant <id|name>] [--base-ref <ref>] [--inspect <ids>] [--depends-on <ids>] [--on-dep-failure fail|cancel|run_anyway] [--max-turns <n>] [--turn-timeout <s>] [--max-concurrent <n>] [--max-depth <n>] [--idempotency-key <key>] [--meta '<json>'] [--json]
  dirijen agent attach [<sessionId>] --role <label> [--name <slug>] [--root <id>] [--parent <id>] [--json]
  dirijen agent send <address|name> "<text>" [--kind <kind>] [--thread <id>] [--steer|--queue] [--no-wake] [--idempotency-key <key>] [--meta '<json>'] [--json]
  dirijen agent ask "<question>" [--to <address|name|parent>] [--options <a,b>] [--thread <id>] [--timeout <s>] [--no-wait] [--json]
  dirijen agent reply <messageId> (--answer "<text>" | --option <id>) [--detail "<text>"] [--json]
  dirijen agent inbox [--unread] [--no-ack] [--thread <id>] [--limit <n>] [--wait] [--timeout <s>] [--json]
  dirijen agent channel post <name> "<text>" [--kind <kind>] [--thread <id>] [--meta '<json>'] [--json]
  dirijen agent channel read <name> [--after-seq <n>] [--thread <id>] [--limit <n>] [--wait] [--timeout <s>] [--json]
  dirijen agent state get <key> [--root <id>] [--json]
  dirijen agent state put <key> --value '<json>' [--root <id>] [--json]
  dirijen agent state cas <key> --value '<json>' (--create | --expected-version <n>) [--root <id>] [--json]
  dirijen agent state list [--prefix <p>] [--limit <n>] [--root <id>] [--json]
  dirijen agent state delete <key> [--expected-version <n>] [--root <id>] [--json]
  dirijen agent progress "<one-line>" [--json]
  dirijen agent report --outcome succeeded|failed|blocked --summary "<result>" [--artifact name=path] [--json]
  dirijen agent event emit <recipe.name> [--data '<json>'] [--root <id>] [--subject <id>] [--json]
  dirijen agent wait [--after-seq <n>] [--root <id>] [--types <a,b>] [--subject <id>] [--subjects <a,b>] [--mode all|any|quorum:N] [--timeout <s>] [--json]
                 (always interrupts on any question/escalation in the run)
  dirijen agent events [--after-seq <n>] [--root <id>] [--types <a,b>] [--subject <id>] [--limit <n>] [--json]
  dirijen agent status [<participantId|name>] [--root <id>] [--role <role>] [--state <state>] [--json]
  dirijen agent cancel <participantId|name> [--reason <text>] [--cascade] [--json]
  dirijen agent diff <participantId|name> [--stat] [--json]
  dirijen agent integrate <participantId|name> --strategy merge|patch|cherry-pick|discard [--dry-run] [--keep-conflict] [--keep-worktree] [--json]
  dirijen agent daemon [--status|--stop] [--idle-ttl <s>] [--json]
`;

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
