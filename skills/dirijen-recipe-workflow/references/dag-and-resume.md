# Workflow — DAG and Resume Reference

Load this before defining/scheduling a workflow graph, handling dependencies or
failure policy, resuming an interrupted run, or validating state records.

## Graph model

Each step definition contains:

| Field | Meaning |
|---|---|
| `id` | Unique step id within the workflow; used in state key `{{state_prefix}}:step:<stepId>` and idempotency key `wf:<workflowId>:<stepId>`. |
| `role`, `name` | Spawn role/name (`<workflowId>-<stepId>`). |
| `profileId` or `match` | Catalog route; resolved with `agent_catalog` before spawn. Never a blind adapter/model. |
| `brief` / `buildBrief(priorOutputs)` | Task instructions; include acceptance criteria and output contract. Downstream briefs may embed prior summaries/outputs. |
| `dependsOn` | Step ids that must succeed (or be tolerated by failure policy) before this step is ready. If no step defines `dependsOn`, implicit linear order `step[i-1] -> step[i]` may apply. |
| `stackOnStep` | Optional step id whose participant worktree is the base (`fromParticipantId` on `agent_spawn`). |
| `workspaceMode` | `shared`, `isolated`, or `readonly`; isolated/readonly require git worktree support. |
| `onFailure` | `"stop"` (default: failed step blocks dependents/workflow) or `"continue"` (record failure, allow dependents per policy). |
| `maxCostTier` | Catalog/cost ceiling for this step. |

Validate the graph is acyclic and every dependency/stackOnStep references a
known step before spawning. Persist the normalized definition under
`{{state_prefix}}:definition`.

## Ready-batch scheduling

1. Recompute status from completed step records.
2. Ready steps = not completed/in-flight, all `dependsOn` steps succeeded (or
   failed with tolerated `continue` policy), and dependencies' participant
   outputs available when needed.
3. Capture cursor with `agent_status({ rootId: "{{root_id}}" })` **before**
   spawning/prompting a batch so fast settlements are not missed.
4. Emit `recipe.workflow.step.started` for each ready step, then spawn workers.
5. Wait boundedly or end turn for wakeups; process settlements as they arrive;
   record step results + events; loop.

Do not spawn the entire graph upfront unless dependencies are declarative and
the server dependency queue is intentionally used; ready-batch scheduling with
explicit `dependsOn` is the safe default and matches failure-policy semantics.

## Step record contract

Key: `{{state_prefix}}:step:<stepId>`

```json
{
  "stepId": "design",
  "status": "succeeded",
  "participantId": "<ParticipantId>",
  "summary": "short verified result",
  "output": { "any": "structured data" },
  "error": "only when failed"
}
```

- `status` is `"succeeded"` or `"failed"`.
- Only `"succeeded"` records count as usable outputs for dependents.
- `summary` feeds downstream `buildBrief`; large structured data belongs in
  `output` (or additional keys under `{{state_prefix}}:...`), not journal
  events (journal retention is bounded).
- Events: `recipe.workflow.step.started`, `.completed` (subjectId participant),
  `.failed` (with error). Only registered `recipe.*` namespace types are
  accepted by `agent_event_emit`.

## Resume semantics

1. Read existing state before spawning anything:

   ```js
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:step:" })
   ```

2. Compatibility: runs produced by the library workflow recipe may store
   records under `wf:<workflowId>:step:<stepId>` with the same record shape.
   When resuming such a run, also list `wf:<workflowId>:step:` and merge
   succeeded records by `stepId`; do not re-run succeeded steps.
3. Build `outputs` from `record.summary` (and `record.output` when present) and
   mark those steps complete/resumed.
4. Reconcile live workers from `agent_status`: if a previously `running` worker
   still exists and is alive, wait/monitor it rather than spawning a duplicate;
   if its lease was revoked/state terminal, record the appropriate result or
   re-run only per failure/retry policy.
5. Record `resumedSteps` in `{{state_prefix}}:result` and report them.

## Failure policy

- `onFailure: "stop"`: when a step fails and `onFailure` is not `"continue"`,
  fail/abort dependent scheduling and the workflow (unless user explicitly
  rescopes); record failure, cancel active steps, close run `failed`.
- `onFailure: "continue"`: record the failed record; dependents may run only if
  the graph permits them, and briefs must state the dependency failed/partial
  so downstream steps do not assume complete input.
- In no case mark a failed step `succeeded`, fabricate output, or silently
  switch to a different model/retry loop.

## Integration order

For isolated/stacked steps, verify each completed step worktree with
`agent_diff({ participantId, stat: true/false })`, pre-check with
`agent_integrate({ participantId, strategy, dryRun: true })`, and integrate in
topological order (stacked dependents after their base). On
`WORKTREE_CONFLICT`, stop; do not force. Request revision, discard, or fail
with a clear report.
