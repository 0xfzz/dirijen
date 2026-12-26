# Swarm — Recovery Guide

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. Follow `nextStep`/`requiredTool`; reload `skillUri` with
   `skill_load({ "name": "dirijen-recipe-swarm" })` or
   `agent_guide({ "recipe": "swarm" })`.
3. Refresh the blackboard and worker state before changing course:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   agent_channel({ action: "read", channel: "{{channel}}", limit: 200 })
   ```

4. Never bypass authority/cost/caps/CAS/worktree/deadline guards or fabricate
   claims/results.

## Scenario: lost claim race (`VERSION_CONFLICT`)

- **Worker**: normal concurrency. Do not retry the same claim. Pick another
  unclaimed task, list tasks again, and claim with `expectedVersion: 0`. If no
  tasks remain, report `succeeded` with "no open tasks" (or as briefed), post
  a short board notice if useful, and end turn.
- **Coordinator**: no intervention needed while workers are live. Only when
  reconciling terminal workers, verify each claim owner and result; mark
  unclaimed tasks as unresolved or assign bounded follow-up.

## Scenario: task seeded late / guardrail phase rejection

- Guardrails may require all tasks/board seeded before spawning or results
  recorded before closing. Follow `nextStep`/`requiredTool` to add the missing
  state records/phase, then retry once.
- Never create alternate task keys; use `{{state_prefix}}:task:<taskId>`.

## Scenario: ask or permission escalation

- `agent_wait` returns `message.question`/`attention.escalated` or host wakes
  coordinator. Answer by message id:

  ```js
  agent_reply({ messageId: "<messageId>", option: "<optionId>" })
  agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
  ```

- Use valid option ids when options exist; invalid options fail with
  `INVALID_STATE`. Escalations with `delegatedAllowed: false` require
  coordinator/human authority; a worker cannot answer its own escalation
  (`UNAUTHORISED`).

## Scenario: `timed_out`

- Inspect `agent_status` for worker states and pending asks; answer pending
  asks first.
- If workers are still live, end turn (expect wakeup) or one new bounded wait
  after checking deadline. Do not spam prompts or shell `sleep`.
- If a worker is `waiting` with too few turns/no instruction, send a concise
  reminder once via `agent_send({ to, kind: "instruction", onBusy: "queue" })`.
- If deadline reached, abort/cleanup and close run failed/cancelled.

## Scenario: worker failed, cancelled, or stalled

- Read worker report/error and inspect claims/results for tasks it owned.
- A failed/cancelled worker may leave a claim without a result. Coordinator can
  record the task failed or reassign it within caps/deadline:
  - do not delete/overwrite a live worker's claim;
  - for abandoned claims, mark task failed or create a new task key/retry
    per explicit policy (preserve audit trail in result state).
- Cancel remaining active workers on abort; never claim success for tasks with
  missing/failed results.

## Scenario: unclaimed tasks remain after workers settle

- Check task list vs claims/results. If deadline/budget permits and caps allow,
  spawn a bounded follow-up worker (new name/idempotency key) or send an
  instruction to a still-available worker to claim remaining tasks.
- If no capacity/time remains, record `unclaimed` tasks in
  `{{state_prefix}}:result`, close run as failed (or partial policy), and report
  clearly.
- Do not spawn unbounded loops to chase tasks.

## Scenario: result missing or malformed

- Required result key `{{state_prefix}}:result:<taskId>` must contain
  `{ taskId, owner, status, summary, artifacts? }`.
- If the worker is live, ask it to write the missing result via `agent_send`
  and wait boundedly; if terminal and cannot, mark the task failed/unresolved
  and report. Do not fabricate results.

## Scenario: board channel issues

- Read with `agent_channel({ action: "read", channel: "{{channel}}", limit: 200 })`;
  check that briefs used the exact channel name (`{{channel}}`, no `channel:`
  prefix mismatch).
- Channel posts are `notice`-style; posting `escalation`/`report`/`answer` to a
  channel fails with `INVALID_STATE`. Use direct `agent_ask`/`agent_reply`/
  `agent_report` for those.
- If `CAP_EXCEEDED` due to message count, reduce board chatter; do not bypass
  the cap.

## Scenario: catalog/cost/cap errors

- `CATALOG_NO_MATCH`/`MODEL_*`: refresh catalog with
  `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` or
  `discover`; fix profile/match or report.
- `COST_TIER_EXCEEDED`: choose allowed route/report; never frontier silently.
- `CAP_EXCEEDED`/`MAX_DEPTH_EXCEEDED`: reduce pool size, reuse workers, or
  fail/report.

## Scenario: worktree integration conflict

- Only relevant if isolated workers were used. Stop integration, do not force
  merge. Request revision from worker, discard via
  `agent_integrate({ participantId, strategy: "discard" })`, or fail/cleanup/
  report. Verify diffs with `agent_diff` before integration.

## Scenario: context loss / compaction

- Reload `skill_load({ "name": "dirijen-recipe-swarm" })`,
  `skill_load({ "name": "dirijen-agent" })`, then read
  `{{state_prefix}}:meta/board/roster`, claims/results, and channel to
  reconstruct progress.

## Scenario: abort or user cancellation

1. Stop spawning/reassigning.
2. Cancel active workers with reason `"swarm_aborted"`, `cascade: true`.
3. Record partial result state (tasks completed/failed/unclaimed), emit
   `recipe.swarm.aborted`.
4. Close run `failed`/`cancelled` and report unresolved work.
