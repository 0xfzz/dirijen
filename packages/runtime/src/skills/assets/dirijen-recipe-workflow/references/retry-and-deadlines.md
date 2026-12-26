# Workflow — Retry and Deadline Policy

## Bounded waits and batching

- **Preferred**: after spawning a ready batch, **end your turn** and let the
  coordination host wake you on step questions, permission escalations, and
  settlements.
- If you wait inside the turn, use bounded, ask-aware `agent_wait` with finite
  `timeoutMs` (for example 60,000–300,000 ms). Never use unbounded waits or
  shell `sleep`.
- Capture `agent_status({ rootId: "{{root_id}}" })` before spawning/prompting;
  use `headSeq` as `afterSeq`. Advance `afterSeq` to returned `headSeq` after
  each wait so fast settlements are not missed.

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

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run. Handle all pending asks first
  (`agent_inbox` -> `agent_reply`), then resume waiting or scheduling.
- Process settled steps as a batch; recompute ready steps and spawn only when a
  dependency succeeded (or its failure is tolerated by `"continue"` policy).

## Deadlines

- Set/update `deadlineAt` (epoch ms) on the run via
  `agent_run({ action: "create" | "update", ... })`; wait `timeoutMs` is a
  relative duration in ms.
- Track the deadline locally. When it expires or a wait returns `timed_out`:
  1. Inspect `agent_status` and pending inbox; answer pending asks.
  2. Stop spawning new ready batches and stop retrying integrations.
  3. Cancel active step workers with
     `agent_cancel({ participantId: "<id>", reason: "workflow_deadline", cascade: true })`.
  4. Record completed/failed/unresolved steps in `{{state_prefix}}:result` and
     close the run `failed` (or `cancelled` for abort), then report partial
     outcome.
- Never extend a deadline silently or keep a run open indefinitely.

## Retry decision table

| Situation | Action |
|---|---|
| `isError` with `nextStep`/`requiredTool` | Perform corrective step/tool call and reload `skillUri` if given; retry once. Never retry unchanged arguments. |
| Transient failure on reads (`agent_status`, `agent_state get`, `agent_events`) | Re-run read once; reconcile against `headSeq`/versions. |
| `timed_out` | Check status/inbox, answer asks, advance cursor; end turn or one new bounded wait. |
| `VERSION_CONFLICT` on step/meta/result state | Re-read key and retry with current `expectedVersion` only if safe; otherwise reconcile with the current record. |
| Spawn retried after uncertain result | Reuse the same `idempotencyKey` (`wf:<workflowId>:<stepId>`) and check step record/status first; never spawn a duplicate step. |
| Step failed | Follow `onFailure`: `"stop"` fails dependents/workflow; `"continue"` records failure and continues as designed. Do not loop re-running a deterministic failure or silently switch models. |
| Catalog/cost/authority/cap/worktree-conflict errors | Do not bypass; fix within authority or report/fail. |

## Resume retries

- If the run was interrupted/restarted, read
  `{{state_prefix}}:step:<stepId>` records (and legacy compatibility prefix in
  `references/dag-and-resume.md`) before spawning. Succeeded steps are never
  re-spawned; failed steps may be re-run only if policy allows and with a fresh
  idempotency key (for example append `:attempt-2`) or after explicit user
  approval.
- Rebuild in-flight knowledge from `agent_status`; do not assume a
  pre-interruption `running` worker is still alive if its lease was revoked.

## Ask handling during waits

- `agent_ask` waits boundedly unless `noWait: true`. If it times out, the ask
  may still be pending: inspect inbox/status before asking again.
- Answer **every** pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })` before ending a
  turn. Permission requests with `delegatedAllowed: false` require coordinator
  or human authority; a participant cannot answer its own escalation.
- First answer wins (CAS); do not retry with a different answer after
  `INVALID_STATE` unless the guardrail explains a valid correction.

## Abort/cleanup sequence

1. Stop scheduling new steps.
2. Cancel active step workers:
   `agent_cancel({ participantId: "<id>", reason: "workflow_aborted", cascade: true })`.
3. Preserve already-written step records and result state with status
   `failed`/`cancelled` and unresolved steps.
4. Close the run: `agent_run({ action: "close", id: "{{run_id}}", state:
   "failed" | "cancelled" })`.
5. Report what completed, what failed/remained, and any worktrees kept.
