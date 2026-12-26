---
name: dirijen-recipe-map-reduce
description: "Use when splitting work into parallel shard mappers, collecting structured shard outputs, and running a dependent reducer to aggregate the final result, including ask handling, failure cleanup, and run closure."
---

# Dirijen Recipe — Map-Reduce

Fan out shard mappers in parallel, have each write structured output to a run
state key, spawn a reducer declared dependent on all mapper participants so it
runs after they settle, collect the reduced result, and close the run cleanly.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}`

If a live value is empty or `none`, use ids returned by the creation step;
keep one run/root and consistent shard keys across mappers/reducer.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root, meta, and shard manifest persisted; shards independent with deterministic ids/keys.
- [ ] Mappers catalog-routed and spawned; roster records mapper ids before reducer spawn.
- [ ] Reducer spawned with `dependsOn: mapperIds` and `onDepFailure: "fail"`.
- [ ] Waits bounded and ask-aware; every pending question/escalation answered.
- [ ] Shard outputs `{{state_prefix}}:shard:<shardId>` validated; failed/missing shards not ignored.
- [ ] Reducer completed and `{{state_prefix}}:reduced` valid (`sources` and `gaps` accurate).
- [ ] Isolated diffs reviewed/integrated (dry run first; conflicts never forced); active participants cancelled.
- [ ] Result state written; run closed on every path; user report truthful about partial/failed shards.

## Guardrails and authority

Recipe-aware server guardrails validate phases/arguments and persist recipe
id/version/digest in run metadata and `{{state_prefix}}:meta`. Malformed
transitions return an MCP `isError: true` result with JSON:

```json
{
  "code": "INVALID_STATE",
  "message": "reducer spawned before mapper participants were recorded",
  "nextStep": "Spawn all shard mappers and record their participant ids under {{state_prefix}}:roster before spawning the dependent reducer.",
  "requiredTool": "agent_spawn",
  "skillUri": "skill://dirijen/dirijen-recipe-map-reduce/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool`; reload `skillUri` with
`skill_load({ "name": "dirijen-recipe-map-reduce" })` or
`agent_guide({ "recipe": "map-reduce" })` when needed. Never bypass a
guardrail with another tool or retry unchanged arguments. Guardrails are
corrective only and never grant authority; catalog/model/cost checks, caps,
scopes, CAS versions, worktrees, and deadlines remain enforced server-side.

## Role routing

- **Coordinator**: plan shards, spawn mappers and dependent reducer, handle
  asks, monitor settlements, integrate if isolated, validate/collect outputs,
  cancel stragglers, close the run, and report.
- **Mapper**: follow your brief and `references/mapper-protocol.md`. Process
  only your shard, write `{{state_prefix}}:shard:<shardId>`, and report.
- **Reducer**: follow your brief and `references/reducer-protocol.md`. Wait for
  dependency scheduling, read all shard outputs, write
  `{{state_prefix}}:reduced`, and report. Do not spawn or close the run.

## Coordinator procedure

### 1. Confirm or create the run

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "map-reduce",
  title: "MapReduce (<n> shards)",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    skillDigest: "<digest if available>"
  }
})
```

Use returned `id` as run/root id. Persist meta and manifest:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    phase: "planning",
    shardCount: 2,
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
agent_state({
  action: "put",
  key: "{{state_prefix}}:manifest",
  rootId: "{{root_id}}",
  value: {
    shards: [
      { id: "shard-1", brief: "<shard 1 scope and expected output>", key: "{{state_prefix}}:shard:shard-1" },
      { id: "shard-2", brief: "<shard 2 scope and expected output>", key: "{{state_prefix}}:shard:shard-2" }
    ],
    reducerKey: "{{state_prefix}}:reduced"
  }
})
```

Choose shard boundaries that are independent, cover the input completely, and
have deterministic ids. Choose mapper/reducer capabilities and cost ceiling
(default `standard`).

### 2. Spawn mappers (parallel)

Route via catalog and spawn each shard mapper with a unique idempotency key:

```js
agent_catalog({
  action: "recommend",
  capabilities: ["<mapperCapability>"],
  maxCostTier: "standard",
  cwd: "{{cwd}}"
})
agent_spawn({
  match: { capabilities: ["<mapperCapability>"], maxCostTier: "standard" },
  role: "mapper",
  name: "map-<shardId>",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "shared",
  maxCostTier: "standard",
  idempotencyKey: "mr:{{run_id}}:map:<shardId>",
  meta: { recipe: "map-reduce", shardId: "<shardId>", shardKey: "{{state_prefix}}:shard:<shardId>" },
  brief: [
    "<shard brief; scope boundaries; what not to do>",
    "Write structured output to run state key {{state_prefix}}:shard:<shardId> via agent_state({ action: \"put\", key: ..., rootId: \"{{root_id}}\", value: { shardId, status, summary, data, artifacts? } }).",
    "Post agent_progress for milestones; ask coordinator via agent_ask when blocked. Call agent_report when done."
  ].join("\n")
})
```

Record mapper ids in the roster; do not spawn the reducer until all mapper ids
are known:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:roster",
  rootId: "{{root_id}}",
  value: {
    mappers: [
      { shardId: "shard-1", participantId: "<mapperId1>", name: "map-shard-1" },
      { shardId: "shard-2", participantId: "<mapperId2>", name: "map-shard-2" }
    ]
  }
})
```

### 3. Spawn the dependent reducer

Spawn the reducer with declarative `dependsOn: [mapperParticipantIds]` and
`onDepFailure: "fail"` so the server queues it until all mappers settle:

```js
agent_catalog({
  action: "recommend",
  capabilities: ["<reducerCapability>"],
  maxCostTier: "standard",
  cwd: "{{cwd}}"
})
agent_spawn({
  match: { capabilities: ["<reducerCapability>"], maxCostTier: "standard" },
  role: "reducer",
  name: "reducer",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "shared",
  maxCostTier: "standard",
  dependsOn: ["<mapperId1>", "<mapperId2>"],
  onDepFailure: "fail",
  idempotencyKey: "mr:{{run_id}}:reducer",
  meta: {
    recipe: "map-reduce",
    shardKeys: ["{{state_prefix}}:shard:shard-1", "{{state_prefix}}:shard:shard-2"],
    outputKey: "{{state_prefix}}:reduced"
  },
  brief: [
    "<reducer aggregation task and output schema; list shard keys>",
    "Read shard outputs via agent_state({ action: \"list\", rootId: \"{{root_id}}\", prefix: \"{{state_prefix}}:shard:\" }).",
    "Write final reduced result to {{state_prefix}}:reduced, then agent_report.",
    "Ask coordinator via agent_ask if shards are missing/invalid; do not modify mapper outputs."
  ].join("\n")
})
```

Update roster/meta phase to `"running"`. If a mapper fails before the reducer
starts, dependency failure policy (`onDepFailure: "fail"`) prevents successful
reduction; coordinator still handles cleanup/reporting.

### 4. Handle asks and wait

After spawning, **end your turn** and expect wakeups when mappers/reducer ask,
escalate permissions, or settle. When woken/interrupted:

```js
agent_status({ rootId: "{{root_id}}" })
agent_inbox({ status: ["pending"], markDelivered: true })
agent_reply({ messageId: "<messageId>", option: "<optionId>" })
agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
```

For intentional in-turn waits, use bounded, ask-aware waits (track reducer and
mapper ids):

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["participant.settled", "message.question", "attention.escalated"],
  subjectId: "<reducerId>",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated`; answer every pending ask before waiting again.
- Answer permission escalations with `option` when options exist, otherwise
  `answer`; `delegatedAllowed: false` requires coordinator/human authority.
- Advance `afterSeq` to returned `headSeq`. On `timed_out`, inspect status and
  deadline; see `references/retry-and-deadlines.md`; never shell `sleep` or
  tight-loop.
- If any mapper is `failed`/`cancelled`, inspect its shard/result and decide:
  abort/fail the run, or retry the shard explicitly within policy/caps (new
  idempotency key) before reducer runs. Do not assume a failed mapper succeeded.

### 5. Validate shard and reduced outputs

When the reducer is terminal (or abort/deadline policy triggers):

```js
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:shard:" })
agent_state({ action: "get", key: "{{state_prefix}}:reduced", rootId: "{{root_id}}" })
agent_status({ rootId: "{{root_id}}" })
```

- Verify every required shard record exists and has a valid status/summary;
  distinguish succeeded vs failed/blocked shards.
- Verify reducer state is `completed` and
  `{{state_prefix}}:reduced` contains the expected structured result
  (`{ status, summary, sections?, sources, artifacts? }`). A missing/malformed
  reduced key is not a successful map-reduce.
- If isolated workspaces were used (e.g. mappers editing files), review
  `agent_diff({ participantId, stat: false })` and integrate completed work via
  `agent_integrate` dry-run then real strategy; on `WORKTREE_CONFLICT`, stop;
  do not force; request revision/discard/fail and report.

### 6. Cleanup, close, report

Cancel any still-active mappers/reducer on abort or leftover waiting:

```js
agent_cancel({ participantId: "<idOrName>", reason: "map-reduce_finished", cascade: false })
```

Write final result state:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:result",
  rootId: "{{root_id}}",
  value: {
    status: "completed",
    completedShards: ["shard-1", "shard-2"],
    failedShards: [],
    reducedKey: "{{state_prefix}}:reduced",
    summary: "<final reduced outcome>"
  }
})
agent_event_emit({
  type: "recipe.map-reduce.reduced",
  rootId: "{{root_id}}",
  data: { shardCount: 2, status: "completed" }
})
```

Update and close the run on **every** exit path:

```js
agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

Close state: `completed` when all required mappers succeeded and reducer
completed with valid output; `failed` when a mapper/reducer failed, shards are
missing, or integration conflicted; `cancelled` for abort. On abort, cancel
active participants with reason `"map-reduce_aborted"` and `cascade: true`,
record partial result, close run, and report unresolved shards.

Report to the user: reduced result summary, shard completion/failures, any
integration status, and state keys.

## State and event conventions

| Key / event | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, phase: "planning" \| "spawning" \| "running" \| "reducing" \| "closed", shardCount, startedAt, deadlineAt? }` |
| `{{state_prefix}}:manifest` | `{ shards: [{ id, brief, key }], reducerKey }` |
| `{{state_prefix}}:roster` | `{ mappers: [{ shardId, participantId, name }], reducer?: { participantId, name } }` |
| `{{state_prefix}}:shard:<shardId>` | Mapper output: `{ shardId, status: "succeeded" \| "failed" \| "blocked", summary, data, artifacts? }` |
| `{{state_prefix}}:reduced` | Reducer output: `{ status, summary, sections?, sources: string[], artifacts? }` |
| `{{state_prefix}}:result` | Coordinator summary: `{ status, completedShards, failedShards, reducedKey, summary }` |
| `recipe.map-reduce.<event>` | Emitted with `agent_event_emit({ type: "recipe.map-reduce.started" \| "recipe.map-reduce.reduced" \| "recipe.map-reduce.aborted", rootId: "{{root_id}}", data: { ... } })`; only registered `recipe.*` namespace types are accepted. |

## References at action gates

- Before interpreting any error or retrying a failed call: load
  `references/error-codes.md`.
- Before extending waits/deadlines or handling timeouts/retries: load
  `references/retry-and-deadlines.md`.
- On ask interruption, mapper/reducer failure, missing shard, or abort/recovery:
  load `references/recovery.md`.
- When writing mapper briefs or debugging shard output: load
  `references/mapper-protocol.md`.
- When writing reducer briefs or debugging aggregation: load
  `references/reducer-protocol.md`.
