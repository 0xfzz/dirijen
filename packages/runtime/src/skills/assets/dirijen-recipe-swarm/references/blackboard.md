# Swarm — Blackboard Reference

Load this before seeding/reconciling tasks, writing worker claim instructions,
or diagnosing CAS/claim conflicts.

## Data model

All keys live under the run state prefix `{{state_prefix}}` (scoped to
`rootId: "{{root_id}}"`). Values are JSON; every `agent_state put` produces a
version, and `expectedVersion` enables optimistic CAS.

### Task seed (`{{state_prefix}}:task:<taskId>`)

```json
{
  "id": "task-1",
  "description": "Write verification notes for module A",
  "acceptance": "Notes cover inputs, outputs, and failure modes",
  "status": "open"
}
```

- Seeded by the coordinator **before** spawning workers.
- Workers list tasks with `agent_state({ action: "list", rootId: "{{root_id}}",
  prefix: "{{state_prefix}}:task:" })`.

### Claim (`{{state_prefix}}:claim:<taskId>`)

```json
{
  "owner": "swarm-1",
  "claimedAt": "2026-12-26T00:00:00Z"
}
```

- Created with `agent_state({ action: "put", key: "{{state_prefix}}:claim:<taskId>",
  rootId: "{{root_id}}", value: {...}, expectedVersion: 0 })`.
- `expectedVersion: 0` means create-only: exactly one concurrent worker can
  win; every loser receives `VERSION_CONFLICT` (`isError: true`) and must pick
  another task instead of retrying/overwriting.
- Do not delete a claim to "release" it unless an explicit coordinator policy
  says so and you own it (use current `expectedVersion`). Preserve claims as
  audit evidence.

### Result (`{{state_prefix}}:result:<taskId>`)

```json
{
  "taskId": "task-1",
  "owner": "swarm-1",
  "status": "succeeded",
  "summary": "Done; verified against acceptance criteria",
  "artifacts": [{ "label": "report", "path": "artifacts/task-1.md" }]
}
```

- Written by the worker that owns the claim, before reporting.
- `status` is `"succeeded"`, `"failed"`, or `"blocked"`.
- Include enough structured detail for coordinator reconciliation; do not rely
  only on channel messages or report summaries.

### Board summary (`{{state_prefix}}:result`)

Written by the coordinator when reconciling: status, counts (`totalTasks`,
`completed`, `failed`, `unclaimed`), claims map, worker states, summary.

### Board channel (`{{channel}}`)

- Used with `agent_channel({ action: "post", channel: "{{channel}}", body })`
  and `agent_channel({ action: "read", channel: "{{channel}}", limit })`.
- Keep posts concise notices (task claimed/completed/blocked). Notices are
  informational; authoritative task state is always the state keys above.
- Do not post `escalation`, `report`, or `answer` kinds to the shared channel
  (server rejects with `INVALID_STATE`); use direct ask/reply/report tools.

## Coordinator seeding and reconciliation

1. Write the board metadata key `{{state_prefix}}:board` and all task keys.
2. Spawn workers with briefs naming the channel, prefixes, and exact claim
   call above; use unique names/idempotency keys.
3. Wait/monitor with ask awareness (handle every pending question/escalation
   via `agent_reply`).
4. After workers settle/abort, list all three prefixes and reconcile:
   - task with claim + succeeded result → completed;
   - task with claim + failed/blocked/missing result → failed/unresolved;
   - task with no claim → unclaimed (assign bounded follow-up or report).
5. Check `agent_status` and roster for unexpected terminals; do not overwrite
   live claims.
6. Persist final `{{state_prefix}}:result`, emit `recipe.swarm.completed` or
   `.aborted`, cancel stragglers, and close the run on every path.

## Common pitfalls

- **Claim without expectedVersion**: unconditional `put` would overwrite
  another worker's claim; always use `expectedVersion: 0` for claims.
- **Retrying a lost claim**: `VERSION_CONFLICT` is normal contention; move to
  another task rather than hammering the same key.
- **Late seeding**: guardrails may reject spawn/claims before all tasks exist;
  seed tasks before spawning workers and follow `nextStep`/`requiredTool` on
  guardrail errors.
- **Lost result on worker failure**: a claimed task without result must be
  recorded as failed/unresolved or reassigned by explicit coordinator policy;
  never fabricate a result.
- **Oversized channel chatter**: respect message caps; state is the canonical
  coordination surface.
