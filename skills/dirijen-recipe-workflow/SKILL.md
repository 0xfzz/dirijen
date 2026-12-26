---
name: dirijen-recipe-workflow
description: "Use when executing a multi-step DAG workflow with explicit dependencies, optional stacked worktrees, structured per-step outputs, failure policy, resumable state, and ordered cleanup under one coordination run."
---

# Dirijen Recipe — Workflow (DAG)

Execute a multi-step workflow whose steps form a directed acyclic graph.
Ready steps run in parallel batches; each step's structured output is recorded
in run state so downstream steps can consume it and interrupted runs can
resume without repeating completed steps.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}`

If a live value is empty or `none`, substitute the id returned by the step
that creates the run; keep one run/root across all calls.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root created; workflowId/meta/definition persisted; graph validated acyclic.
- [ ] Resume check lists existing step records (and legacy compatibility prefix when applicable); succeeded steps skipped.
- [ ] Catalog routes verified; only ready steps spawned with dependencies/stack mapping correct.
- [ ] Step events and records written under `{{state_prefix}}:step:<stepId>`.
- [ ] Waits bounded and ask-aware; every pending question/escalation answered.
- [ ] `onFailure` policy honored; failed steps never marked succeeded or fabricated.
- [ ] Isolated/stacked diffs reviewed and integrated in topological order (dry run first; conflicts never forced).
- [ ] Active workers cancelled on abort; result persisted; run closed on every path; user report accurate.

## Guardrails and authority

Recipe-aware server guardrails validate phases/arguments and persist recipe
id/version/digest in run metadata and `{{state_prefix}}:meta`. Malformed
transitions return an MCP `isError: true` result with JSON:

```json
{
  "code": "INVALID_STATE",
  "message": "step build depends on step design which has not succeeded",
  "nextStep": "Run or resume step design and record its step record under {{state_prefix}}:step:design before spawning build.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-workflow/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool`; reload `skillUri` with
`skill_load({ "name": "dirijen-recipe-workflow" })` or
`agent_guide({ "recipe": "workflow" })` when needed. Never bypass a guardrail
with another tool or retry unchanged arguments. Guardrails are corrective only
and never grant authority; catalog/model/cost checks, caps, scopes, CAS
versions, worktrees, and deadlines remain enforced server-side.

## Role routing

- **Coordinator**: own the run, graph, ready-batch scheduling, step outputs,
  failure policy, integration, resume, and closure.
- **Step worker**: follow your brief and `references/worker-protocol.md`. Work
  only your assigned step, write its structured record/state key, and report.
  Do not spawn/schedule other steps or close the run.

## Coordinator procedure

### 1. Confirm or create the run and workflow definition

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "workflow",
  title: "<workflowId>",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    workflowId: "<workflowId>",
    skillDigest: "<digest if available>"
  })
})
```

Persist normalized graph metadata (step ids, role, brief/buildBrief inputs,
profile/match, maxCostTier, dependsOn, stackOnStep, workspaceMode, onFailure):

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    workflowId: "<workflowId>",
    phase: "planning",
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
agent_state({
  action: "put",
  key: "{{state_prefix}}:definition",
  rootId: "{{root_id}}",
  value: {
    workflowId: "<workflowId>",
    steps: [
      {
        id: "design",
        role: "Designer",
        profileId: "<profileId>",
        brief: "<brief or buildBrief inputs>",
        dependsOn: [],
        stackOnStep: null,
        workspaceMode: "shared",
        onFailure: "stop"
      }
    ]
  }
})
```

Limits on `onFailure`: `"stop"` (default; failed step blocks dependents and
aborts the workflow) or `"continue"` (record the failure but allow dependents
to run). Validate the graph is acyclic and dependencies reference known step
ids; if any step defines `dependsOn`, use explicit dependencies; if no step
defines `dependsOn`, linear order (`step[i-1] -> step[i]`) may be used.

### 2. Resume check

Before spawning anything, load existing step records. A step with
`status: "succeeded"` is already complete and must not be re-run:

```js
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:step:" })
```

Also check the legacy compatibility prefix if resuming an older/library workflow
run (see `references/dag-and-resume.md`). Build `completed` map
`stepId -> { participantId, summary, output? }` and reuse those summaries in
downstream briefs.

### 3. Schedule ready steps

A step is ready when it is not completed/in-flight and all dependencies have
succeeded (or failed with that dependency's `onFailure: "continue"` policy).
Capture the journal cursor **before** spawning (`agent_status` -> `headSeq`).
For each ready step in the batch:

1. Emit start:

   ```js
   agent_event_emit({
     type: "recipe.workflow.step.started",
     rootId: "{{root_id}}",
     data: { workflowId: "<workflowId>", stepId: "<stepId>" }
   })
   ```

2. Spawn the step worker catalog-first:

   ```js
   agent_catalog({ action: "recommend", capabilities: ["<capability>"], maxCostTier: "standard", cwd: "{{cwd}}" })
   agent_spawn({
     profileId: "<profileId>", // or match: { capabilities: [...], maxCostTier: "standard" }
     role: "<role>",
     name: "<workflowId>-<stepId>",
     cwd: "{{cwd}}",
     rootId: "{{root_id}}",
     workspaceMode: "isolated",
     maxCostTier: "standard",
     brief: "<step brief built from prior step output summaries; include acceptance criteria and state key {{state_prefix}}:step:<stepId>>",
     dependsOn: ["<depParticipantId>"], // omit when step has no dependencies
     onDepFailure: "fail",              // only meaningful with dependsOn
     fromParticipantId: "<stackOnStep participantId>", // omit unless stackOnStep is set
     idempotencyKey: "wf:<workflowId>:<stepId>",
     meta: { recipe: "workflow", stepId: "<stepId>", stateKey: "{{state_prefix}}:step:<stepId>" }
   })
   ```

   Omit `dependsOn` when the step has no dependencies; omit
   `fromParticipantId` unless `stackOnStep` is set; use `"shared"`/`"readonly"`
   workspace mode when appropriate. Spawn only ready steps; do not spawn a
   dependent before its prerequisites have recorded success.

### 4. Await batch progress and record results

End your turn after dispatching a batch and expect wakeups, or use a bounded,
ask-aware wait inside the turn:

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["participant.settled", "message.question", "attention.escalated"],
  subjectIds: ["<stepParticipantId1>", "<stepParticipantId2>"],
  mode: "any",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on `message.question` or
  `attention.escalated`. Read `agent_inbox({ status: ["pending"],
  markDelivered: true })` and answer every pending ask with `agent_reply`
  (`option` when options exist, else `answer`; permission escalations included).
- Advance `afterSeq` to returned `headSeq`. On `timed_out`, check status and
  deadline; see `references/retry-and-deadlines.md`.
- When a worker settles, inspect `agent_status({ rootId: "{{root_id}}" })` and
  read its structured output (from state key and/or report summary). Determine
  `succeeded` vs `failed` from worker state/report and output validity.
- Record the step record in state and emit the matching event:

  ```js
  agent_state({
    action: "put",
    key: "{{state_prefix}}:step:<stepId>",
    rootId: "{{root_id}}",
    value: {
      stepId: "<stepId>",
      status: "succeeded",
      participantId: "<participantId>",
      summary: "<summary>",
      output: { "<optional structured output>" }
    }
  })
  agent_event_emit({
    type: "recipe.workflow.step.completed",
    rootId: "{{root_id}}",
    subjectId: "<participantId>",
    data: { workflowId: "<workflowId>", stepId: "<stepId>", summary: "<summary>" }
  })
  ```

  On failure record `status: "failed"` with `error`/summary and emit
  `recipe.workflow.step.failed`. If the step's `onFailure` is `"stop"` (and a
  dependent requires it), abort/fail the workflow; if `"continue"`, keep going
  according to graph policy.

- Loop: recompute ready steps from updated records; spawn the next ready
  batch; wait again. For isolated/stacked steps, verify diffs and integrate
  completed worktrees in topological order using `agent_diff` (stat/diff) and
  `agent_integrate` (dry run then merge/patch/cherry-pick; `discard` for
  rejected). On `WORKTREE_CONFLICT`, stop/fail or request revision; never force.

### 5. Finish, integrate, and close

When every step has a terminal record (or the workflow is aborted):

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:result",
  rootId: "{{root_id}}",
  value: {
    workflowId: "<workflowId>",
    status: "completed",
    completedSteps: ["<stepId>"],
    failedSteps: [],
    resumedSteps: [],
    summary: "<final outcome>"
  }
})
agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

- Close as `completed` only if all required steps succeeded (or failed steps
  were explicitly tolerated by `"continue"` policy and the user accepts the
  partial outcome); otherwise close as `failed`. Use `cancelled` for user
  abort.
- Cancel any still-active step workers on abort/failure:
  `agent_cancel({ participantId: "<id>", reason: "workflow_aborted", cascade: true })`.
- Report step results, integrated/discarded worktrees, failures/blockers, and
  state keys to the user.

## State and event conventions

| Key / event | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, workflowId, phase: "planning" \| "running" \| "integrating" \| "closed", startedAt, deadlineAt? }` |
| `{{state_prefix}}:definition` | `{ workflowId, steps: [{ id, role, profileId?/match?, brief/buildBrief inputs, dependsOn, stackOnStep, workspaceMode, onFailure }] }` |
| `{{state_prefix}}:step:<stepId>` | `{ stepId, status: "succeeded" \| "failed", participantId, summary, output?, error? }` |
| `{{state_prefix}}:result` | `{ workflowId, status, completedSteps: string[], failedSteps: string[], resumedSteps: string[], summary }` |
| `recipe.workflow.step.started` / `.completed` / `.failed` | Emitted with `agent_event_emit({ type, rootId: "{{root_id}}", subjectId?, data: { workflowId, stepId, summary?/error? } })`; only registered `recipe.*` namespace types are accepted. |

## References at action gates

- Before retrying any failed call or handling an `isError` payload: load
  `references/error-codes.md`.
- Before extending waits/deadlines or choosing retry behavior: load
  `references/retry-and-deadlines.md`.
- On ask interruption, worker failure/stall, conflict, or abort: load
  `references/recovery.md`.
- When writing step briefs or debugging worker output: load
  `references/worker-protocol.md`.
- Before scheduling/resuming a graph or checking dependency/failure policy:
  load `references/dag-and-resume.md`.
