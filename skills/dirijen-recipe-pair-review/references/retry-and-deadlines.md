# Pair Review — Retry and Deadline Policy

## Bounded waits and round pacing

- **Preferred**: dispatch coder/reviewer work, then **end your turn**. The
  coordination host wakes the coordinator session when a child asks a question,
  requests permission/escalates, or settles.
- When waiting inside a turn, use bounded, ask-aware `agent_wait` with a finite
  `timeoutMs` (for example 60,000–300,000 ms). Never use unbounded waits, tight
  loops, or shell `sleep`.
- Capture `headSeq` from `agent_status({ rootId: "{{root_id}}" })` before
  waiting/prompting; advance `afterSeq` to returned `headSeq` after every wait.

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  subjectId: "<coderOrReviewerId>",
  types: ["participant.settled", "message.question", "attention.escalated"],
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run, even with a single `subjectId`. Answer
  every pending ask (`agent_inbox` -> `agent_reply`) before waiting again.
- Wait for terminal state (`completed`/`failed`/`cancelled`) of the current
  coder/reviewer, not merely one turn completion, unless your policy
  intentionally collects intermediate turns. Check `agent_status` to confirm.
- If a coder reports completion and then receives revision instructions, wait
  for its new terminal state before re-diffing and spawning the next reviewer.

## Deadlines

- Set/update `deadlineAt` (epoch ms) on the run via
  `agent_run({ action: "create" | "update", ... })`; wait `timeoutMs` is a
  relative duration in ms.
- Track the deadline locally. When it expires or a wait returns `timed_out`:
  1. Inspect `agent_status` and pending inbox; answer pending asks.
  2. Stop spawning new reviewer rounds.
  3. Cancel active coder/reviewer with
     `agent_cancel({ participantId: "<idOrName>", reason: "pair-review_deadline", cascade: false })`.
  4. Record partial result/verdict status under `{{state_prefix}}:result` and
     close the run `failed` (or `cancelled` for abort); report partial outcome.
- Never silently extend a deadline or keep a rejected worktree integrated.

## Retry decision table

| Situation | Action |
|---|---|
| `isError` with `nextStep`/`requiredTool` | Perform corrective step/tool call and reload `skillUri` if given; retry once. Never retry unchanged arguments. |
| Transient failure on reads (`agent_status`, `agent_state get`, `agent_diff`, `agent_events`) | Re-run read once with same args; reconcile via `headSeq`/state. |
| `timed_out` | Check status/inbox, answer pending asks, advance cursor; end turn or one new bounded wait. |
| `VERSION_CONFLICT` on verdict/roster/result state | Re-read key and retry with current version only if no conflicting writer; for reviewer verdict, let reviewer own write or fail/recover rather than overwriting. |
| Spawn retried after uncertain result | Reuse same `idempotencyKey` and check roster/status first so no duplicate coder/reviewer is created. |
| Revision round after rejection | Allowed while `round < maxRounds` and budget/caps permit; send focused notes to coder, then re-diff and spawn a fresh reviewer for the next round. Do not loop beyond `maxRounds` without user approval. |
| Catalog/cost/authority/cap/worktree-conflict errors | Do not bypass; fix within authority or report/fail. |

## Ask handling during waits

- `agent_ask` waits boundedly unless `noWait: true`. If a wait/ask times out,
  the ask may still be pending: inspect `agent_inbox({ status: ["pending"] })`
  and `agent_status` before re-asking.
- Answer **every** pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })`. Permission requests
  are escalations (`attention.escalated`); `delegatedAllowed: false` requires
  coordinator or human authority.
- First answer wins (CAS); participants cannot answer their own escalations
  (`UNAUTHORISED`).

## Abort/cleanup sequence

1. Stop scheduling review rounds.
2. Cancel active coder/reviewer:
   `agent_cancel({ participantId: "<idOrName>", reason: "pair-review_aborted", cascade: true })`.
3. Preserve existing round/verdict state; do not integrate unapproved work. If
   policy requires abandoning the coder worktree, discard it explicitly via
   `agent_integrate({ participantId: "<coderId>", strategy: "discard" })`.
4. Write result state with `status: "failed" | "cancelled"` and unresolved
   review details, then close run:
   `agent_run({ action: "close", id: "{{run_id}}", state: "failed" | "cancelled" })`.
5. Report approval status/rounds/diff and what was discarded or left.
