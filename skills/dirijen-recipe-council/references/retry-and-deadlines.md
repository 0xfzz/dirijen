# Council — Retry and Deadline Policy

## Bounded waits and round synchronization

- **Preferred**: prompt peers for the round, then **end your turn**. The
  coordination host wakes the chair session on peer questions, permission
  escalations, turn completions, and settlements.
- When waiting inside a turn, use bounded, ask-aware `agent_wait` with a finite
  `timeoutMs` (for example 60,000–300,000 ms). Never use unbounded waits,
  tight loops, or shell `sleep`.
- Capture `agent_status({ rootId: "{{root_id}}" })` before prompting a round;
  use its `headSeq` as `afterSeq`. Advance `afterSeq` to the returned `headSeq`
  after every wait.

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  types: ["participant.turn.completed", "participant.settled", "message.question", "attention.escalated"],
  subjectIds: ["<peerId1>", "<peerId2>"],
  mode: "any",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on `message.question` or
  `attention.escalated` in the run, even with narrow filters. Answer every
  pending ask (`agent_reply`) before resuming.
- A round is complete when every non-terminal peer has reached the expected
  `turnCount` for that round and is `waiting` (with `autoSettle:
  explicit_only`), or per the explicit failure policy. Check with
  `agent_status`; do not infer completion solely from a timeout or one peer's
  message.
- If a peer failed/cancelled mid-round, do not wait indefinitely for it; follow
  `references/recovery.md` (abort/fail or continue per user policy).

## Deadlines

- Set/update `deadlineAt` (epoch milliseconds) on the run envelope via
  `agent_run({ action: "create" | "update", ... })`. Wait `timeoutMs` is a
  relative duration in milliseconds.
- Track the deadline locally. When it is reached or a wait returns `timed_out`:
  1. Inspect `agent_status` and pending inbox; handle pending asks.
  2. Stop prompting new rounds.
  3. Cancel remaining peers with
     `agent_cancel({ participantId: "<id>", reason: "council_deadline", cascade: false })`.
  4. Record partial results/verdict status (`failed`/`cancelled`) under
     `{{state_prefix}}:verdict` or result note.
  5. Close the run with `agent_run({ action: "close", id: "{{run_id}}", state:
     "failed" | "cancelled" })` and report partial outcome.
- Never silently extend a run deadline or keep peers paused awaiting a new
  round after deadline expiry.

## Retry decision table

| Situation | Action |
|---|---|
| `isError` with `nextStep`/`requiredTool` | Perform the corrective step/tool call and reload `skillUri` if given; retry once. Never retry unchanged arguments. |
| Transient failure on read (`agent_status`, `agent_state get`, `agent_events`, `agent_channel read`) | Re-run the read once with same args; reconcile via `headSeq`/state versions. |
| `timed_out` on wait/ask/inbox | Check status/inbox; answer pending asks; end turn or one new bounded wait. |
| `VERSION_CONFLICT` on round/roster/verdict state | Re-read key and retry with current version only if no concurrent writer should own it; otherwise reconcile first. |
| Duplicate spawn after uncertain result | Reuse same `idempotencyKey` and check roster/status before spawning. |
| `CATALOG_NO_MATCH`, `COST_TIER_EXCEEDED`, `UNAUTHORISED`, `CAP_EXCEEDED`, `TARGET_IN_OTHER_RUN` | Do not bypass or switch models silently; fix inputs within authority or report. |
| Peer failed/blocked | Decide explicitly: replace/re-run if policy and caps allow (new idempotency key), or abort council and report. Do not infinite-loop re-prompts. |

## Ask handling during waits

- `agent_ask` waits boundedly unless `noWait: true`. If the chair's reply wait
  returns `timed_out`, the ask remains pending: inspect
  `agent_inbox({ status: ["pending"] })` and re-check before re-asking.
- Every pending `message.question` and `attention.escalated` (including
  permission requests) must be answered by `messageId` with
  `agent_reply({ messageId, option? | answer?, detail? })` before ending the
  turn.
- A peer cannot answer its own escalation; if an escalation has
  `delegatedAllowed: false`, it requires coordinator or human authority.

## Abort/cleanup sequence

1. Stop prompting peers.
2. Cancel all remaining peers with `reason: "council_aborted"`.
3. Preserve round snapshots already written; write a result/verdict note with
   status `failed` or `cancelled` if a final verdict was required.
4. Close the run: `agent_run({ action: "close", id: "{{run_id}}", state:
   "failed" | "cancelled" })`.
5. Report what rounds completed and what remained unresolved; do not present
   partial debate as a finished consensus.
