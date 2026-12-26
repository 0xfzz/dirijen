# Orchestrator — Retry and Deadline Policy

## Bounded waits and wakeups

- **Preferred**: dispatch work, record outputs/roster, then **end your turn**.
  The coordination host wakes this session automatically on child questions,
  permission escalations, and settlements.
- Use `agent_wait` only when you intentionally wait inside the current turn,
  and always with a finite `timeoutMs` (for example 60,000–300,000 ms). A
  single wait is bounded; do not use unbounded waits or shell `sleep`.
- Capture the cursor before spawning/prompting: call
  `agent_status({ rootId: "{{root_id}}" })` and use its `headSeq` as
  `afterSeq` for later waits. Advance `afterSeq` to the returned `headSeq`
  after every wait.
- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run, even with narrow `types`/`subjectIds`.
  Handle all pending asks first with `agent_reply`, then resume waiting or
  dispatch.

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["message.question", "attention.escalated", "participant.settled"],
  subjectIds: ["<id1>", "<id2>"],
  mode: "any",
  timeoutMs: 60000
})
```

## Deadlines

- Set a run deadline when creating the run (`agent_run({ action: "create",
  deadlineAt: <epoch ms> })`) or update it with `agent_run({ action: "update",
  id: "{{run_id}}", deadlineAt: ... })`. Deadlines are epoch milliseconds,
  while wait `timeoutMs` is a relative duration in milliseconds.
- Track the deadline locally as well. When it is reached or a wait returns
  `timed_out`:
  1. Inspect `agent_status({ rootId: "{{root_id}}" })` and pending inbox.
  2. Stop dispatching new tasks; do not silently extend the deadline.
  3. Cancel remaining active workers with
     `agent_cancel({ participantId: "<id>", reason: "orchestrator_deadline", cascade: true })`.
  4. Persist partial results and close the run as `failed` (or `cancelled`
     when aborted by request), then report unresolved tasks clearly.
- Deadlines are enforced server-side too; a server guardrail/error must be
  followed rather than worked around.

## Retry decision table

| Situation | Allowed action |
|---|---|
| Structured `isError` with `nextStep`/`requiredTool` | Perform the corrective step/tool call, reload `skillUri` if present, then retry once. Never retry unchanged arguments. |
| Transient transport/timeout during a read (`agent_status`, `agent_state get`, `agent_events`) | Re-run the read once with the same arguments; reconcile against `headSeq`/versions. |
| `timed_out` on wait/ask/inbox | Check status/inbox; answer pending asks; end turn or perform one new bounded wait. |
| Lost CAS race (`VERSION_CONFLICT`) on a task claim/output | Re-read key; retry only if semantically safe. For exclusive claims, move on rather than overwriting. |
| Spawn request retried after uncertain result | Reuse the same `idempotencyKey` and check roster/status first to avoid duplicates. |
| `CATALOG_NO_MATCH`, `COST_TIER_EXCEEDED`, `UNAUTHORISED`, `CAP_EXCEEDED`, `WORKTREE_CONFLICT`, `TARGET_IN_OTHER_RUN` | Do not retry with a different model/identity/forced merge. Fix inputs within authority or report failure. |
| Worker turn failed/blocked | Decide explicitly: send revision instruction to a live worker (within caps/cost), cancel dependents, or fail the run. Do not loop restarts. |

## Ask and escalation retries

- `agent_ask` waits boundedly unless `noWait: true`. On `timed_out`, the
  question may still be pending; inspect `agent_inbox({ status: ["pending"] })`
  and `agent_status` before asking again. Never duplicate the same ask in a
  tight loop.
- If an escalation has `delegatedAllowed: false`, route it to the coordinator
  or human authority instead of retrying as a participant.
- Answer every pending question/escalation before ending a turn; pending asks
  can stall children and the whole run.

## Abort/cleanup sequence

1. Stop issuing new spawns/prompts.
2. Cancel active workers: `agent_cancel({ participantId: "<id>", reason:
   "orchestrator_aborted", cascade: true })`.
3. Leave worktrees intact unless policy calls for discard; record which
   worktrees/participants remain.
4. Write `{{state_prefix}}:result` with `status: "failed" | "cancelled"` and
   unfinished tasks.
5. Close the run: `agent_run({ action: "close", id: "{{run_id}}", state:
   "failed" | "cancelled" })`.
6. Report failure/partial outcome to the user; do not claim completed work.
