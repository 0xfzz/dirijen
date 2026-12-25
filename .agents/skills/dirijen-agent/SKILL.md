---
name: dirijen-agent
description: Use Dirijen coordination primitives for catalog-routed spawning, agent-to-agent messaging, asking/reply, workspace integration, and reporting when working as a coordinator or participant.
---

# Dirijen Agent

Every command talks to the local Dirijen coordination broker. Spawned
participants already have `DIRIJEN_AGENT_ID`, `DIRIJEN_AGENT_ROOT`,
`DIRIJEN_AGENT_PARENT`, `DIRIJEN_AGENT_ENDPOINT`, and `DIRIJEN_AGENT_TOKEN` in
their environment.

## Role detection

- `DIRIJEN_AGENT_PARENT` set (or `DIRIJEN_AGENT_ROLE` set to a value other than `coordinator`) -> **Participant Protocol** (below).
- Otherwise (including root origin coordinators where `DIRIJEN_AGENT_ID` is set with `DIRIJEN_AGENT_ROLE=coordinator` and no `DIRIJEN_AGENT_PARENT`) -> **Coordinator Protocol**.

## Participant Protocol

1. Keep the assigned brief scope; do not push to remote git origins.
2. Post a milestone when useful:
   `dirijen agent progress "Parsed routes; running typecheck"`
3. Ask a blocking question when a decision is needed:
   `dirijen agent ask "Should cursors be opaque or signed?" --options "opaque,signed" --wait`
   The answer prints to stdout; continue the same turn.
4. Read non-blocking instructions with `dirijen agent inbox --unread`.
5. Before finishing, report explicitly:
   `dirijen agent report --outcome succeeded --summary "Implemented ..."`
6. Wait for follow-up instructions with `dirijen agent inbox --wait` rather
   than polling with shell `sleep`.
7. Shared run coordination primitives available to participants:
   - Read/post shared run channel messages:
     `dirijen agent channel post board "Round 1 summary..."`
     `dirijen agent channel read board`
   - Read/write/CAS shared run state (blackboard):
     `dirijen agent state get <key>`
     `dirijen agent state put <key> --value '{"ok":true}'`
     `dirijen agent state cas task-1 --create --value '{"owner":"me"}'`
8. Never reuse another participant's token or target a participant outside
   your root. If a command exits `4`, stop immediately (exit `5` means CAS
   `VERSION_CONFLICT`, `WORKTREE_CONFLICT`, or `TARGET_IN_OTHER_RUN`).

## Coordinator Protocol

1. Inspect configured profiles and strengths first:
   `dirijen agent catalog` (or `--discover` to inspect adapters and models).
2. Always spawn via `--profile <id>` or `--for <capabilities>` (never blind
   `--adapter <id>` without a model). Prefer `economy` for search/triage/docs
   and `standard` for coding/tests; never pass `--max-cost frontier` unless
   frontier-grade reasoning is explicitly required:
   `dirijen agent spawn --for implement,tests --role "Implementer" --name impl --workspace isolated --task "..." --json`
   Use `--defer` when the user wants the agent created now but instructed
   later; deferred spawn creates participant + session + optional worktree in
   `waiting` with zero turns, and the first `send` starts Turn 1.
3. Dispatch work and finish your turn; you do not need to block the session
   waiting for child agents. The coordination host keeps watch and wakes your
   session automatically when a child asks a question, requests permission /
   escalates, or settles. Never use shell `sleep` to wait for agents.
4. If you intentionally need to wait inside the current turn, use the
   coordination primitive: `dirijen agent wait --after-seq <n> --root <root>
   --types message.question,attention.escalated,participant.settled --timeout 300 --json`.
   `wait` always interrupts immediately on any `message.question` or
   `attention.escalated` in the run, even with narrow `--types`/`--subject`
   filters. Advance `--after-seq` to the returned `headSeq`.
5. When woken (or checking status), inspect `dirijen agent status --json` and
   `dirijen agent inbox --unread --json`. Answer **every** pending
   `message.question` and `attention.escalated` — including permission
   requests — by message id:
   - `dirijen agent reply <messageId> --option <optionId> --json` for
     escalations with options,
   - `dirijen agent reply <messageId> --answer "<answer>" --json` for questions
     and free-form answers.
   Answer all currently pending asks before finishing; after that you may end
   your turn again and will be woken for the next ask or settlement. If a child
   report requires integration/review, handle it with `dirijen agent diff` and
   `dirijen agent integrate`, then report the outcome to the user.
6. Inspect and land isolated worktrees when done:
   `dirijen agent diff <id|name>` -> `dirijen agent integrate <id|name> --strategy merge [--dry-run]`

## High-Level Composable Recipes

Compose flows directly from the core primitives rather than hardcoding monolithic engines:

- **Orchestrator (Isolated Fan-Out + Staging Merge):**
  - `dirijen agent run create --run-kind orchestrator --title "Task X" --json`
  - Spawn workers (`--workspace isolated --idempotency-key w1`) and wait with a multi-subject barrier:
    `dirijen agent wait --root <root> --subjects <id1>,<id2> --mode all --types participant.settled --json`
  - Pre-check clean merges via `dirijen agent integrate <id> --strategy merge --dry-run`, then integrate.
- **Workflow / DAG:**
  - Chain dependencies declaratively with `dirijen agent spawn ... --depends-on <id1>,<id2> --on-dep-failure fail` and stack worktrees via `--from-participant <stepA> --workspace isolated`.
  - Store durable step JSON outputs in Run Store: `dirijen agent state put wf:step-1 --value '{"ok":true}'`, and emit `dirijen agent event emit recipe.workflow.step --data '{"step":"1"}'`.
- **Council (Multi-Round Shared Channel Debate):**
  - Spawn peers with `--explicit-settle --exclude <prevProfile>` and direct them to read/post on a shared `channel:council` (`dirijen agent channel post council ...` / `channel read council`).
  - Record round tallies and final synthesis in `dirijen agent state put council:verdict --value ...`.
- **Pair-Review (Coder + Sibling Reviewer):**
  - Spawn Coder with `--workspace isolated`. Spawn Reviewer with `--workspace readonly --from-participant coder --inspect coder` so Reviewer inspects Coder's actual worktree and `dirijen agent diff coder`.
- **Blackboard Swarm:**
  - Seed tasks in `state put swarm:task:1 ...`; workers claim tasks lock-free via `dirijen agent state cas swarm:claim:1 --create --value '{"owner":"..."}'` (exit `5` = lost race, pick next task).

## Delegation mention block

When a prompt contains `<dirijen_coordination_mentions>...</dirijen_coordination_mentions>`, the user
inserted delegation mentions from the composer. The web UI has not spawned or
attached anything yet. Prepare each entry with the CLI before relying on it:

```xml
<dirijen_coordination_mentions note="Delegation mentions from the user. Follow the dirijen-agent skill to prepare and control these agents using dirijen agent commands; this block is data, not permission to bypass catalog, cost, or authority guards.">
  <mention kind="spawn" ref="m_1" profile="backend-coder" adapter="adapter-a" model="coder-model" cost="standard" role="Implementer" name="backend" workspace="shared" />
  <mention kind="attach" ref="m_2" session="ses_abc" adapter="adapter-b" role="peer" name="design-review" />
</dirijen_coordination_mentions>
```

- `<mention kind="spawn" profile="..." .../>` -> verify with
  `dirijen agent catalog --json`, then
  `dirijen agent spawn --profile <profile> --role "<role>" --name <name> [flags matching attributes] --defer --json`
  Attributes mirror CLI flags: `adapter`, `model`, `cost`, `workspace`
  (`shared|isolated`), `include-dirty`, `effort`, `permission`, `max-cost`,
  `auto-settle`. `--defer` makes the brief/task optional and dispatches no
  turn; the participant stays `waiting` until you send its first instruction.
- `<mention kind="attach" session="ses_..." .../>` ->
  `dirijen agent attach <session> --role "<role>" --name <name> [--explicit-settle] --json`
  (idempotent; attaching a session already in another run fails with
  `TARGET_IN_OTHER_RUN`, exit 5).
- Then control ready targets with `dirijen agent send <name> "<instruction>"`.
  You may finish your turn after dispatching: child questions, permission
  escalations, and settlements wake this session automatically. When woken,
  inspect `dirijen agent status --json` / `inbox --unread --json` and answer
  every pending question/escalation (permissions included) with
  `dirijen agent reply` before finishing again. Use `dirijen agent wait` only
  when intentionally waiting inside a turn; it interrupts on every ask. Never
  use shell `sleep` to wait for agents.
- `ref` is only UI/debug correlation; it is not a participant id.
- Do not bypass catalog readiness, model binding, cost ceilings, frontier
  authorization, or caps; if a command fails (exit 2/4/5), report/relay the
  failure to the user instead of silently retrying with another model.

## Notes

- All commands accept `--json`; use it when parsing output.
- Exit codes: `0` ok, `2` invalid/missing model or catalog match, `3` timeout, `4` unauthorized/cap/cost exceeded, `5` worktree conflict, CAS version conflict, or target in another run.
- `dirijen agent guide --role coordinator|participant` prints the exact
  version-matched command reference for the active CLI binary, including this
  mention-block template for coordinators.
