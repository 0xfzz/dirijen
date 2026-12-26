---
name: dirijen-recipe-orchestrator
description: "Use when coordinating fan-out work across multiple catalog-routed workers with isolated worktrees, task/dependency tracking, ask handling, diff review, staged integration, and clean run closure. This is the default recipe for delegation mentions and multi-task execution."
---

# Dirijen Recipe — Orchestrator

Coordinate one run that splits an objective into tasks, spawns catalog-routed
workers (usually in isolated worktrees), tracks structured task outputs and
handles asks, reviews diffs, pre-checks then integrates completed work, and
closes the run cleanly.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}`

If a live value above is empty or `none`, use the ids returned by the step that
creates the run/participant; keep one consistent run/root across all calls.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root confirmed or created; recipe id/version persisted in `{{state_prefix}}:meta`.
- [ ] Catalog checked; every worker routed via `profileId`/`match` within cost/caps.
- [ ] Plan/roster persisted; task briefs include acceptance criteria and output state key.
- [ ] Deferred/follow-up instructions sent; turn ended to expect wakeups.
- [ ] Every pending question/escalation answered by `messageId` (options/permissions included).
- [ ] Waits bounded and ask-aware; cursor advanced; no shell `sleep`/polling.
- [ ] Task outputs verified in `{{state_prefix}}:task:<taskId>`; diffs reviewed with `agent_diff`.
- [ ] `agent_integrate` dry run clean before real integration; conflicts never forced.
- [ ] Active workers cancelled; result state written; run closed (`completed`/`failed`/`cancelled`); user report cites state keys.

## Guardrails and authority

Recipe-aware server guardrails validate phases and arguments and persist the
recipe id/version/digest in run metadata and `{{state_prefix}}:meta`. A
malformed transition returns an MCP tool error (`isError: true`) whose text is
a JSON payload:

```json
{
  "code": "INVALID_STATE",
  "message": "cannot start integration before task outputs are recorded",
  "nextStep": "Record each completed task output under {{state_prefix}}:task:<taskId>, then retry the dry-run integration.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-orchestrator/SKILL.md"
}
```

- On `isError`, parse the payload, follow `nextStep` exactly, call
  `requiredTool` next, and reload the skill named by `skillUri` with
  `skill_load({ "name": "dirijen-recipe-orchestrator" })` or
  `agent_guide({ "recipe": "orchestrator" })` when needed.
- Never bypass a guardrail with another tool, retry unchanged arguments, or
  invent alternate state keys.
- Guardrails never grant authority. Catalog readiness/model binding, cost
  ceilings, caps/depth, scopes, CAS versions, worktree leases, and run
  deadlines remain enforced server-side.

## Role routing

- **Coordinator**: follow the ordered steps below. You own the run envelope,
  spawning, asks, integration, and closure.
- **Worker**: follow your dispatch brief and
  `references/worker-protocol.md`; write the task output contract to the state
  key named in your brief and report with `agent_report`. Do not create runs,
  spawn outside granted scopes, or integrate your own work unless explicitly
  authorized.

## Coordinator procedure

### 1. Confirm or create the run envelope

Check the live run first; create one only when none exists:

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "orchestrator",
  title: "<short objective title>",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    skillDigest: "<digest from skill metadata if available>"
  }
})
```

Use the returned `id` as the run/root id for every later call. Record the phase
and plan metadata (CAS only if you expect concurrent writers):

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    phase: "planning",
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
```

### 2. Catalog-first planning

Inspect ready profiles and choose routes by capability/cost before spawning:

```js
agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })
agent_catalog({ action: "discover" })
agent_catalog({
  action: "recommend",
  capabilities: ["implement"],
  maxCostTier: "standard",
  cwd: "{{cwd}}"
})
agent_catalog({ action: "get", id: "<profileId>", cwd: "{{cwd}}" })
```

- Prefer `economy` for search/triage/docs and `standard` for coding/tests.
  Never use `frontier` unless explicitly required and authorized.
- If catalog/model/cost checks fail (`CATALOG_NO_MATCH`,
  `COST_TIER_EXCEEDED`, `MODEL_NOT_CATALOGED`, etc.), report the failure; do
  not silently substitute a model or bypass ceilings.
- Define the task plan as structured data: task id, role, name, brief,
  profile/match, workspace mode, dependencies, output contract, acceptance
  criteria. Persist it:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:plan",
  rootId: "{{root_id}}",
  value: {
    objective: "<objective>",
    tasks: [
      {
        id: "task-1",
        role: "Implementer",
        name: "impl",
        profileId: "<profileId>",
        workspaceMode: "isolated",
        dependsOn: [],
        brief: "<self-contained task brief>",
        outputKey: "{{state_prefix}}:task:task-1"
      }
    ]
  }
})
```

### 3. Spawn tasks

Spawn only catalog-verified profiles or capability matches. Use one
`idempotencyKey` per task so retries cannot duplicate participants:

```js
agent_spawn({
  profileId: "<profileId>",
  role: "<role>",
  name: "<taskName>",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  brief: "<self-contained brief, constraints, acceptance criteria, output key {{state_prefix}}:task:<taskId>>",
  workspaceMode: "isolated",
  maxCostTier: "standard",
  dependsOn: [],
  onDepFailure: "fail",
  idempotencyKey: "orch:{{run_id}}:<taskId>",
  meta: {
    recipe: "orchestrator",
    taskId: "<taskId>",
    outputKey: "{{state_prefix}}:task:<taskId>"
  }
})
```

Or with capability routing:

```js
agent_spawn({
  match: { capabilities: ["implement", "tests"], maxCostTier: "standard", excludeProfiles: [] },
  role: "Implementer",
  name: "impl",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  brief: "<brief>",
  workspaceMode: "isolated",
  maxCostTier: "standard",
  idempotencyKey: "orch:{{run_id}}:impl",
  meta: { recipe: "orchestrator", taskId: "task-1" }
})
```

Notes:

- Use `workspaceMode: "isolated"` for code edits needing independent worktrees;
  `"shared"` for read-only analysis/docs in the shared workspace;
  `"readonly"` for inspection-only peers. Isolated/readonly modes require git
  with at least one commit and a configured workspace port.
- `dependsOn: ["<participantId>"]` queues a worker until dependencies settle;
  `onDepFailure` accepts `"fail" | "cancel" | "run_anyway"`. Prefer `"fail"`.
- For staged dispatch, `deferPrompt: true` creates the participant/session/
  worktree with zero turns; the first `agent_send` starts Turn 1.
- Record the spawned roster:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:roster",
  rootId: "{{root_id}}",
  value: {
    "task-1": { participantId: "<id>", name: "<name>", role: "<role>", stateKey: "{{state_prefix}}:task:task-1" }
  }
})
```

### 4. Dispatch and handle asks

Send instructions to deferred or follow-up tasks, then **end your turn** and
expect wakeups when workers ask, escalate permission, or settle:

```js
agent_send({
  to: "<nameOrId>",
  kind: "instruction",
  body: "<instruction or remaining detail>",
  onBusy: "queue",
  idempotencyKey: "orch:{{run_id}}:<taskId>:instruction"
})
```

When woken, inspect and answer **every** pending ask before ending the turn:

```js
agent_status({ rootId: "{{root_id}}" })
agent_inbox({ status: ["pending"], markDelivered: true })
agent_reply({ messageId: "<messageId>", option: "<optionId>" })
agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
```

- Permission requests are escalations (`attention.escalated`): use the option
  id when options exist, otherwise `answer`. If `delegatedAllowed: false`, the
  ask requires coordinator or human authority; never fake authority.
- First answer wins; answer all currently pending questions/escalations,
  including permissions, then finish again if nothing remains pending.
- If you must wait inside the turn, use one bounded, ask-aware wait:

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["message.question", "attention.escalated", "participant.settled"],
  subjectIds: ["<participantId1>", "<participantId2>"],
  mode: "any",
  timeoutMs: 60000
})
```

`agent_wait` always interrupts immediately on any `message.question` or
`attention.escalated` in the run. Advance `afterSeq` to the returned `headSeq`;
never poll with shell `sleep`, never use an unbounded wait, and on `timed_out`
check status then end your turn or follow
`references/retry-and-deadlines.md`.

### 5. Review task outputs and handle failures

Workers write their structured output to `{{state_prefix}}:task:<taskId>` and
call `agent_report`. Read the roster and outputs, then inspect worktrees:

```js
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:task:" })
agent_status({ rootId: "{{root_id}}" })
agent_diff({ participantId: "<idOrName>", stat: true })
agent_diff({ participantId: "<idOrName>", stat: false })
```

- Treat a task as complete only when the worker state is `completed`, its
  report/state output is present, and the diff matches the acceptance criteria.
- If a worker is `failed`/`cancelled` or blocked: decide whether to request a
  revision with `agent_send` (respecting cost/caps), mark dependent tasks
  failed, or abort. Do not silently re-spawn with a different model.
- Preserve structured results in state; do not rely only on report summaries
  for downstream steps.

### 6. Pre-check and integrate isolated work

For each completed isolated worker in dependency order:

```js
agent_integrate({ participantId: "<idOrName>", strategy: "merge", dryRun: true })
```

- If the dry run reports a conflict (`WORKTREE_CONFLICT`), stop: do not force
  the merge. Request a revision from the worker (`agent_send` with the
  conflict/notes), choose `discard` for rejected work, or fail/clean up the run
  and report.
- After dry runs pass, integrate:

```js
agent_integrate({
  participantId: "<idOrName>",
  strategy: "merge",
  dryRun: false,
  keepWorktree: false
})
```

Strategies: `merge`, `patch`, `cherry-pick`, `discard`. Use `keepConflict`/
`keepWorktree` only when follow-up inspection is intended. Never push to a
remote git origin. See `references/integration-and-cleanup.md` for conflict and
cleanup details.

### 7. Persist results, cancel stragglers, close the run

Record the final summary:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:result",
  rootId: "{{root_id}}",
  value: {
    status: "completed",
    integrated: [{ participantId: "<id>", status: "integrated" }],
    failed: [],
    summary: "<final result>"
  }
})
```

Cancel any still-active workers (failure/abort path uses `cascade: true`):

```js
agent_cancel({ participantId: "<idOrName>", reason: "orchestrator_aborted", cascade: true })
```

Close the run on **every** exit path:

```js
agent_run({
  action: "update",
  id: "{{run_id}}",
  meta: { phase: "closed", outcome: "completed" }
})
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

Use `state: "completed"` when all required tasks succeeded and integrated (or
were intentionally discarded per policy), `"failed"` when required work failed
or integration conflicted, and `"cancelled"` when aborted. Report the outcome,
diff/integration status, state keys, and any unresolved work to the user.

## State and event conventions

| Key / type | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, skillDigest?, phase: "planning" \| "spawning" \| "awaiting_workers" \| "reviewing" \| "integrating" \| "closed", startedAt, deadlineAt? }` |
| `{{state_prefix}}:plan` | `{ objective, tasks: [{ id, role, name, profileId?, match?, workspaceMode, dependsOn, brief, outputKey }] }` |
| `{{state_prefix}}:roster` | `{ [taskId]: { participantId, name, role, stateKey } }` |
| `{{state_prefix}}:task:<taskId>` | Worker output: `{ taskId, participantId, status: "succeeded" \| "failed" \| "blocked", summary, filesChanged?, artifacts?, stateKey }` |
| `{{state_prefix}}:result` | `{ status, integrated: [{ participantId, status }], failed: [], summary }` |
| `recipe.orchestrator.<event>` | Emitted with `agent_event_emit({ type: "recipe.orchestrator.tasks.spawned" \| "recipe.orchestrator.integrated" \| "recipe.orchestrator.failed", rootId: "{{root_id}}", data: { ... } })`. Only registered `recipe.*` namespace event types are accepted. |

## References at action gates

- Before interpreting any error or retrying a failed call: load
  `references/error-codes.md`.
- Before extending a wait, handling a deadline, or retrying spawn/integration:
  load `references/retry-and-deadlines.md`.
- When an ask interrupts a wait, a worker stalls, or recovery/abort is needed:
  load `references/recovery.md`.
- When writing worker briefs or debugging worker behavior: load
  `references/worker-protocol.md`.
- Before diff review, integration, or cleanup: load
  `references/integration-and-cleanup.md`.
