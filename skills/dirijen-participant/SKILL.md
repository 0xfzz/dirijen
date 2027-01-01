---
name: dirijen-participant
description: "Use when you are a spawned or attached participant in a Dirijen run: report your result, ask your parent, read and answer messages, and wait without polling. To spawn or manage agents yourself, load dirijen-agent."
---

# Dirijen participant

Another agent gave you a task through Dirijen. Your brief defines the scope,
workspace and expected output. The server enforces your identity and scopes.

## Do the task, then report

```js
agent_report({ outcome: "succeeded", summary: "<verified result>" })
// outcome: "succeeded" | "failed" | "blocked"; optional artifacts: [{ label, path }]
```

- Report once, truthfully, including what failed or was not verified.
- The report is your result. After it, end your turn with a short answer.

## Talk to your parent

| Need | Call |
|---|---|
| A milestone on long work | `agent_progress({ body: "<one line>" })` |
| A blocking question | `agent_ask({ to: "parent", kind: "question", body: "<question>", options: ["a", "b"] })` |
| Permission or approval | `agent_ask({ to: "parent", kind: "escalation", body: "<request>" })` |
| Unread instructions | `agent_inbox({ status: ["pending"], markDelivered: true })` |
| Answer a question sent to you | `agent_reply({ messageId: "<id>", answer: "<answer>" })` |

The answer to `agent_ask` returns in the same turn when it arrives in time. On
`timed_out`, check the inbox, then end your turn or try once more.

## Rules

- Stay in your scope and workspace. Do not push to remote git origins.
- Do not create runs, or spawn outside your granted scopes.
- Never wait with `sleep` or a polling loop: end your turn and you are woken.
- On a structured error, follow `nextStep`. For `UNAUTHORISED`, `CAP_EXCEEDED`,
  `COST_TIER_EXCEEDED`, `WORKTREE_*` or `TARGET_IN_OTHER_RUN`, stop and report it.
- For a recipe role, a shared channel, run state, worktrees or spawning, load the
  full guide: `skill_load({ name: "dirijen-agent" })`.

## Without MCP tools

Use these only when no `agent_*` tool is in your tool list:

```bash
dirijen agent report --outcome succeeded|failed|blocked --summary "<result>" --json
dirijen agent progress "<status>" --json
dirijen agent ask "<question>" [--options "a,b"] --json
dirijen agent inbox --unread --json
dirijen agent reply <messageId> --answer "<answer>" --json
```
