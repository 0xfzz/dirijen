# Swarm — Retry and Deadline Policy

## Bounded waits and worker pool monitoring

- **Preferred**: seed tasks, spawn workers, then **end your turn**. The host
  wakes the coordinator session on worker questions, permission escalations,
  and settlements.
- When waiting inside the turn, use bounded, ask-aware `agent_wait` with finite
  `timeoutMs` (for example 60,000–300,000 ms). Never use unbounded waits, tight
  loops, or shell `sleep`.
- Capture `headSeq` from `agent_status({ rootId: "{{root_id}}" })` before
  waiting/prompting; advance `afterSeq` to returned `headSeq` after every wait.

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["participant.settled", "message.question", "attention.escalated"],
  subjectIds: ["<workerId1>", "<workerId2>"],
  mode: "any",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run, even with narrow filters. Handle all
  pending asks via `agent_reply` first.
- Use `mode: "any"` and re-check `agent_status` for all workers terminal, or
  `mode: "all"` with `subjectIds` only when you are sure no worker can settle
  without needing an ask; ask events still interrupt. Never wait indefinitely
  for a worker that failed/cancelled.
- Workers whose task claim lost a CAS race (`VERSION_CONFLICT`) should move on
  and may settle with "no tasks left"; that is normal, not a failure.

## Deadlines

- Set/update `deadlineAt` (epoch ms) on run create/update; wait `timeoutMs` is
  relative ms.
- Track deadline locally. When it expires or a wait returns `timed_out`:
  1. Inspect `agent_status` and pending inbox; answer pending asks.
  2. Stop spawning new workers/retries.
  3. Cancel active workers with
     `agent_cancel({ participantId: "<idOrName>", reason: "swarm_deadline", cascade: false })`.
  4. Reconcile tasks/results; record partial result with unresolved tasks and
     close run `failed` (or `cancelled` for abort); report.
- Never silently extend deadline or leave a run active with dead workers.

## Retry decision table

| Situation | Action |
|---|---|
| `isError` with `nextStep`/`requiredTool` | Perform corrective step/tool call and reload `skillUri` if given; retry once. Never retry unchanged arguments. |
| Transient read failure (`agent_status`, `agent_state list/get`, `agent_channel read`, `agent_events`) | Re-run read once with same args; reconcile via `headSeq`/versions. |
| `timed_out` | Check status/inbox, answer asks, advance cursor; end turn or one new bounded wait. |
| `VERSION_CONFLICT` on claim `expectedVersion: 0` | Normal race: **do not retry same task**; list next unclaimed task and claim it with `expectedVersion: 0`. |
| `VERSION_CONFLICT` on coordinator roster/meta/result | Re-read key and retry with current version only if safe; otherwise reconcile. |
| Spawn retried after uncertain result | Reuse same `idempotencyKey` and check roster/status first; no duplicate worker. |
| Worker failed/stalled | Inspect claims/results; reassign abandoned tasks only if worker is terminal/cancelled (bounded policy), or mark failed/unresolved. Do not steal claims from live workers. |
| Catalog/cost/authority/cap/worktree-conflict errors | Do not bypass; fix within authority or report/fail. |

## Ask handling during waits

- `agent_ask` waits boundedly unless `noWait: true`. If it times out, the ask
  may still be pending: check `agent_inbox({ status: ["pending"], markDelivered:
  true })` and status before re-asking.
- Answer **every** pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })`. Permissions with
  `delegatedAllowed: false` require coordinator or human authority.
- First answer wins (CAS); participants cannot answer their own escalations.

## Abort/cleanup sequence

1. Stop spawning/reassigning tasks.
2. Cancel active workers:
   `agent_cancel({ participantId: "<idOrName>", reason: "swarm_aborted", cascade: true })`.
3. Reconcile existing claims/results and write partial
   `{{state_prefix}}:result` (`status: "failed" | "cancelled"`, unresolved tasks).
4. Emit `recipe.swarm.aborted` if appropriate.
5. Close run: `agent_run({ action: "close", id: "{{run_id}}", state: "failed" | "cancelled" })`.
6. Report completed tasks, unresolved tasks, and any retained worktrees.
