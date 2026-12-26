# Map-Reduce — Retry and Deadline Policy

## Bounded waits and dependency scheduling

- **Preferred**: spawn mappers and the dependent reducer, then **end your
  turn**. The host wakes the coordinator session on questions, permission
  escalations, and settlements.
- When waiting inside the turn, use bounded, ask-aware `agent_wait` with finite
  `timeoutMs` (for example 60,000–300,000 ms). Never use unbounded waits, tight
  loops, or shell `sleep`.
- Capture `headSeq` from `agent_status({ rootId: "{{root_id}}" })` before
  waiting/prompting; advance `afterSeq` to returned `headSeq` after every wait.

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  subjectId: "<reducerId>",
  types: ["participant.settled", "message.question", "attention.escalated"],
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run. Answer all pending asks first
  (`agent_inbox` -> `agent_reply`), then resume waiting or handling failures.
- The reducer is queued by the server via `dependsOn` until all mappers settle;
  you do not need to poll its state to start it. You may monitor mappers too
  via `agent_status` / additional waits if their asks/failures need attention.
- If a mapper fails/cancels before reducer starts, handle policy immediately
  (see `references/recovery.md`) rather than waiting for the reducer forever.
- Advance `afterSeq` to returned `headSeq`. On `timed_out`, inspect status and
  deadline; never shell `sleep` or tight-loop.

## Deadlines

- Set/update `deadlineAt` (epoch ms) on run create/update; wait `timeoutMs` is
  relative ms.
- Track deadline locally. When it expires or a wait returns `timed_out`:
  1. Inspect `agent_status` and pending inbox; answer pending asks.
  2. Stop spawning new mappers/reducer.
  3. Cancel active participants with
     `agent_cancel({ participantId: "<idOrName>", reason: "map-reduce_deadline", cascade: true })`.
  4. Record partial result state (completed/failed/missing shards), close run
     `failed` (or `cancelled` for abort), and report.
- Never silently extend deadline or claim a partial reduction complete.

## Retry decision table

| Situation | Action |
|---|---|
| `isError` with `nextStep`/`requiredTool` | Perform corrective step/tool call and reload `skillUri` if given; retry once. Never retry unchanged arguments. |
| Transient failure on reads (`agent_status`, `agent_state get/list`, `agent_events`) | Re-run read once with same args; reconcile via `headSeq`/versions. |
| `timed_out` | Check status/inbox, answer asks, advance cursor; end turn or one new bounded wait. |
| `VERSION_CONFLICT` on coordinator state | Re-read key and retry with current version only if safe; do not overwrite mapper shard outputs. |
| Spawn retried after uncertain result | Reuse same `idempotencyKey` (`mr:{{run_id}}:map:<shardId>` / `mr:{{run_id}}:reducer`) and check roster/status first; never duplicate a mapper/reducer. |
| Mapper failed/blocked | Decide explicitly: if a shard is retry-worthy and policy/caps/cost allow, spawn a replacement mapper with a fresh idempotency key (e.g. `:attempt-2`) and update roster before reducer runs; otherwise mark shard failed and plan to fail/report. Do not silently ignore a failed shard. |
| Reducer failed/violated output | Do not loop restarts; inspect shard completeness/output, record failure, cleanup/close failed, report. A retry requires explicit user/policy approval and a fresh idempotency key; prior output remains audit evidence. |
| Catalog/cost/authority/cap/worktree-conflict errors | Do not bypass; fix within authority or report/fail. |

## Ask handling during waits

- `agent_ask` waits boundedly unless `noWait: true`. On timeout, the ask may
  still be pending: check `agent_inbox({ status: ["pending"], markDelivered:
  true })` and status before re-asking.
- Answer **every** pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })`. Permissions with
  `delegatedAllowed: false` require coordinator or human authority; a
  participant cannot answer its own escalation.
- First answer wins (CAS).

## Abort/cleanup sequence

1. Stop spawning retries/waves.
2. Cancel active mappers/reducer:
   `agent_cancel({ participantId: "<idOrName>", reason: "map-reduce_aborted", cascade: true })`.
3. Preserve existing shard records; write result state with status
   `failed`/`cancelled` and completed/failed/missing shards.
4. Emit `recipe.map-reduce.aborted` if appropriate.
5. Close run: `agent_run({ action: "close", id: "{{run_id}}", state: "failed" | "cancelled" })`.
6. Report what was reduced/partial and what remains.
