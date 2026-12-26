---
name: dirijen-recipe-swarm
description: "Use when distributing many independent tasks across a worker pool using a shared blackboard with lock-free CAS task claims, a board channel for notices, and coordinator reconciliation and cleanup."
---

# Dirijen Recipe — Blackboard Swarm

Seed a task queue into run state, spawn a pool of catalog-routed workers that
claim tasks atomically with optimistic CAS (`expectedVersion: 0`), post short
notices on the shared board channel, write structured results, and let the
coordinator reconcile all claims/results and close the run cleanly.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}` · Board channel: `{{channel}}`

If a live value is empty or `none`, use the ids/channel created by the step;
keep the board channel name consistent for all workers.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root meta and board persisted; all tasks seeded before spawning workers.
- [ ] Worker pool catalog-routed within caps; briefs include channel, prefixes, and claim CAS template.
- [ ] Claims always use `expectedVersion: 0`; `VERSION_CONFLICT` handled by moving to the next task.
- [ ] Results written to `{{state_prefix}}:result:<taskId>` before report; board notices concise.
- [ ] Waits bounded and ask-aware; every pending question/escalation answered.
- [ ] All workers terminal/deadline policy resolved; tasks/claims/results reconciled (completed/failed/unclaimed).
- [ ] Isolated diffs integrated (if used) with dry run first and no forced conflicts; active workers cancelled.
- [ ] Final `{{state_prefix}}:result` written; run closed on every path; user report accurate.

## Guardrails and authority

Recipe-aware server guardrails validate phases/arguments and persist recipe
id/version/digest in run metadata and `{{state_prefix}}:meta`. Malformed
transitions return an MCP `isError: true` result with JSON:

```json
{
  "code": "INVALID_STATE",
  "message": "task claims cannot be seeded after spawning workers",
  "nextStep": "Seed all tasks under {{state_prefix}}:task:<taskId> before spawning the worker pool.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-swarm/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool`; reload `skillUri` with
`skill_load({ "name": "dirijen-recipe-swarm" })` or
`agent_guide({ "recipe": "swarm" })` when needed. Never bypass a guardrail
with another tool or retry unchanged arguments. Guardrails are corrective only
and never grant authority; catalog/model/cost checks, caps, scopes, CAS
versions, worktrees, and deadlines remain enforced server-side.

## Role routing

- **Coordinator**: seed the board, spawn workers, handle asks, monitor
  settlements, reconcile claims/results, integrate if isolated, cancel
  stragglers, close the run, and report.
- **Worker**: follow your brief and `references/worker-claim-protocol.md`.
  List tasks, claim one atomically with `expectedVersion: 0`, do the task,
  write the result, post a board notice, and report. On `VERSION_CONFLICT`,
  move to another task; never overwrite another worker's claim.

## Coordinator procedure

### 1. Confirm or create the run

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "swarm",
  title: "Swarm (<n> tasks)",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    skillDigest: "<digest if available>"
  }
})
```

Use returned `id` as run/root id. Initialize meta and board state:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    phase: "seeding",
    channel: "{{channel}}",
    workerCount: 3,
    taskCount: 6,
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
```

### 2. Seed tasks (before spawning workers)

Write each task as structured state under `{{state_prefix}}:task:<taskId>`:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:task:<taskId>",
  rootId: "{{root_id}}",
  value: {
    id: "<taskId>",
    description: "<clear independent work item>",
    acceptance: "<acceptance criteria/expected result>",
    status: "open"
  }
})
```

Also record the ordered task id list/board metadata:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:board",
  rootId: "{{root_id}}",
  value: {
    channel: "{{channel}}",
    tasks: ["<taskId1>", "<taskId2>"],
    resultsPrefix: "{{state_prefix}}:result:",
    claimsPrefix: "{{state_prefix}}:claim:"
  }
})
agent_event_emit({
  type: "recipe.swarm.seeded",
  rootId: "{{root_id}}",
  data: { taskCount: 2, channel: "{{channel}}" }
})
```

Update meta phase to `"spawning"`. Seed all tasks before workers start so no
worker sees a partially populated queue.

### 3. Spawn the worker pool

Route via catalog; choose `workspaceMode: "shared"` unless each task edits
disjoint files and needs isolated worktrees (then enforce per-worker diff/
integration policy). Keep the pool within caps.

```js
agent_catalog({
  action: "recommend",
  capabilities: ["<capability>"],
  maxCostTier: "standard",
  cwd: "{{cwd}}"
})
agent_spawn({
  match: { capabilities: ["<capability>"], maxCostTier: "standard" },
  role: "swarm-worker",
  name: "swarm-1",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "shared",
  maxCostTier: "standard",
  idempotencyKey: "swarm:{{run_id}}:worker:1",
  meta: { recipe: "swarm", workerIndex: 1, channel: "{{channel}}" },
  brief: [
    "Swarm blackboard channel: {{channel}} (post/read with agent_channel).",
    "Tasks prefix: {{state_prefix}}:task: — list with agent_state({ action: \"list\", rootId: \"{{root_id}}\", prefix: \"{{state_prefix}}:task:\" }).",
    "Claim one task atomically with agent_state({ action: \"put\", key: \"{{state_prefix}}:claim:<taskId>\", rootId: \"{{root_id}}\", value: { owner: \"<your name/id>\", claimedAt: \"<ISO date>\" }, expectedVersion: 0 }).",
    "If VERSION_CONFLICT, move to another unclaimed task.",
    "Complete it, write {{state_prefix}}:result:<taskId> with { taskId, owner, status, summary, artifacts? }, post a short notice to {{channel}}, then agent_report.",
    "Ask coordinator via agent_ask on blockers; never touch another worker's claim."
  ].join("\n")
})
```

Spawn workers with unique names/idempotency keys; update roster:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:roster",
  rootId: "{{root_id}}",
  value: {
    "swarm-1": { participantId: "<id1>", name: "swarm-1", role: "swarm-worker" },
    "swarm-2": { participantId: "<id2>", name: "swarm-2", role: "swarm-worker" }
  }
})
agent_event_emit({
  type: "recipe.swarm.spawned",
  rootId: "{{root_id}}",
  data: { workerCount: 2 }
})
```

### 4. Monitor workers and answer asks

After dispatch, **end your turn** and expect wakeups when workers question,
escalate permission, or settle. When woken/interrupted:

```js
agent_status({ rootId: "{{root_id}}" })
agent_inbox({ status: ["pending"], markDelivered: true })
agent_reply({ messageId: "<messageId>", option: "<optionId>" })
agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
```

For intentional in-turn waiting, use a bounded, ask-aware wait; track all
workers until terminal (or deadline/policy):

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["participant.settled", "message.question", "attention.escalated"],
  subjectIds: ["<id1>", "<id2>"],
  mode: "any",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated`; handle pending asks before resuming.
- Advance `afterSeq` to returned `headSeq`. On `timed_out`, inspect status and
  deadline; see `references/retry-and-deadlines.md`. Never shell `sleep` or
  tight-loop.
- Worker claim conflicts are normal (`VERSION_CONFLICT`): workers move on; the
  coordinator does not intervene unless a worker is stuck/blocked.
- A worker with no unclaimed tasks left reports/settles; do not require it to
  wait indefinitely.

### 5. Reconcile claims, tasks, and results

When all workers are terminal (or deadline/policy reached), read the full
blackboard:

```js
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:task:" })
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:claim:" })
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:result:" })
agent_channel({ action: "read", channel: "{{channel}}", limit: 200 })
agent_status({ rootId: "{{root_id}}" })
```

Reconcile:

- Every task should have a claim owned by a worker and a result record. For
  unclaimed tasks, either spawn/resume a bounded follow-up worker (within caps/
  deadline) or record them as `unclaimed`/incomplete and report.
- For claimed-but-no-result tasks (worker failed/aborted), mark failed or
  request retry if policy allows; do not steal another live worker's claim.
- Validate result records contain `{ taskId, owner, status, summary }`;
  collect failures/blockers.
- If workers edited isolated worktrees, inspect with
  `agent_diff({ participantId, stat: false })`, pre-check with
  `agent_integrate({ ..., strategy: "merge", dryRun: true })`, then integrate
  completed work; on `WORKTREE_CONFLICT`, stop/do not force, request revision/
  discard/fail and report.

### 6. Cleanup, close, report

Cancel any still-active workers (normal finish or abort):

```js
agent_cancel({ participantId: "<idOrName>", reason: "swarm_finished", cascade: false })
```

Write final result state:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:result",
  rootId: "{{root_id}}",
  value: {
    status: "completed",
    totalTasks: 6,
    completed: 6,
    failed: 0,
    unclaimed: 0,
    claims: { "<taskId>": { "owner": "<worker>" } },
    workers: [{ name: "swarm-1", state: "completed" }],
    summary: "<final summary>"
  }
})
agent_event_emit({
  type: "recipe.swarm.completed",
  rootId: "{{root_id}}",
  data: { totalTasks: 6, completed: 6, failed: 0 }
})
```

Update and close the run on **every** exit path:

```js
agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

Close state: `completed` when required tasks completed and any leftover policy
was satisfied; `failed` when workers failed/required tasks unresolved or
integration conflicted; `cancelled` for abort. On abort, cancel active workers
with reason `"swarm_aborted"`, `cascade: true`, record partial result/status,
close run, and report unresolved tasks.

## State and event conventions

| Key / event | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, phase: "seeding" \| "spawning" \| "running" \| "reconciling" \| "closed", channel, workerCount, taskCount, startedAt, deadlineAt? }` |
| `{{state_prefix}}:board` | `{ channel, tasks: string[], resultsPrefix, claimsPrefix }` |
| `{{state_prefix}}:roster` | `{ [workerName]: { participantId, name, role } }` |
| `{{state_prefix}}:task:<taskId>` | Seed task: `{ id, description, acceptance, status: "open" }` |
| `{{state_prefix}}:claim:<taskId>` | Claim record created with `expectedVersion: 0`: `{ owner, claimedAt, participantId? }` |
| `{{state_prefix}}:result:<taskId>` | Worker result: `{ taskId, owner, status: "succeeded" \| "failed" \| "blocked", summary, artifacts? }` |
| `{{state_prefix}}:result` | Coordinator summary: `{ status, totalTasks, completed, failed, unclaimed, claims, workers, summary }` |
| `{{channel}}` | Board channel used with `agent_channel({ action: "post" \| "read", channel: "{{channel}}", ... })` for short notices. |
| `recipe.swarm.<event>` | Emitted with `agent_event_emit({ type: "recipe.swarm.seeded" \| "recipe.swarm.spawned" \| "recipe.swarm.completed" \| "recipe.swarm.aborted", rootId: "{{root_id}}", data: { ... } })`; only registered `recipe.*` namespace types are accepted. |

## References at action gates

- Before interpreting any error or retrying a failed call: load
  `references/error-codes.md`.
- Before extending waits/deadlines or handling timeouts/retries: load
  `references/retry-and-deadlines.md`.
- On ask interruption, lost CAS race, stalled/failed worker, or abort/recovery:
  load `references/recovery.md`.
- When writing worker briefs or debugging claim behavior: load
  `references/worker-claim-protocol.md`.
- Before seeding/reconciling the blackboard or handling claim conflicts: load
  `references/blackboard.md`.
