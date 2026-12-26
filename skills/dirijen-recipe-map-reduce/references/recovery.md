# Map-Reduce — Recovery Guide

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. Follow `nextStep`/`requiredTool`; reload `skillUri` with
   `skill_load({ "name": "dirijen-recipe-map-reduce" })` or
   `agent_guide({ "recipe": "map-reduce" })`.
3. Refresh live state before changing course:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   ```

4. Never bypass authority/cost/caps/CAS/worktree/deadline guards or fabricate
   shard/reduced outputs.

## Scenario: ask or permission escalation

- Mapper/reducer asks via `agent_ask`; `agent_wait` returns
  `message.question`/`attention.escalated` or host wakes coordinator.
- Answer by message id:

  ```js
  agent_reply({ messageId: "<messageId>", option: "<optionId>" })
  agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
  ```

- Use valid option ids when options exist; invalid options fail with
  `INVALID_STATE`. Escalations with `delegatedAllowed: false` require
  coordinator/human authority; participants cannot answer their own escalations
  (`UNAUTHORISED`).
- Resume waiting with returned `headSeq` or end turn.

## Scenario: `timed_out`

- Inspect `agent_status` for mapper/reducer states, `turnCount`, reports, and
  pending inbox.
- If still working, end turn (expect wakeup) or one new bounded wait after
  checking deadline. If a worker is `waiting` with no instruction, send one
  concise instruction; do not spam.
- If deadline expired, abort/cleanup and close run failed/cancelled.

## Scenario: mapper failed, cancelled, or blocked

- Read mapper state/report and inspect whether
  `{{state_prefix}}:shard:<shardId>` exists with valid status.
- If blocked on external dependency: relay/answer ask or record shard blocked
  and treat run as failed unless policy explicitly tolerates missing shard.
- If failed and reducer has not started (or policy allows replacement before
  reducer runs):
  - if budget/caps permit and user/policy authorizes a retry, spawn a
    replacement mapper with a new idempotency key (`mr:{{run_id}}:map:<shardId>:attempt-2`),
    update roster/manifest, and wait; preserve failed shard record/audit.
  - otherwise mark shard failed, cancel/fail dependent reducer path, close run
    failed, and report.
- Do not decrement/ignore failed shard or let reducer claim full coverage.

## Scenario: reducer dependency/failure

- `onDepFailure: "fail"` means failed mapper dependencies prevent clean
  reduction. If reducer is `failed`/`cancelled` or never runs because a mapper
  failed, inspect shard statuses, cancel active participants, record
  failed/missing shards in result state, close run failed, and report.
- If reducer completed its turn but `{{state_prefix}}:reduced` is missing or
  malformed: verify with `agent_state({ action: "get", key:
  "{{state_prefix}}:reduced", rootId: "{{root_id}}" })`.
  - If reducer still live, send focused instruction to write the reduced key
    per contract and report; wait boundedly.
  - If terminal and cannot fix, mark run failed; do not fabricate reduction.
- Do not silently retry reducer with another model.

## Scenario: missing or malformed shard output

- Required `{{state_prefix}}:shard:<shardId>` must contain
  `{ shardId, status, summary, data, artifacts? }` (per brief contract).
- If mapper is live, send focused instruction to write missing/malformed
  output; wait boundedly.
- If terminal and cannot fix, record shard failed/missing and apply failure
  policy; reducer must be told/observe missing shard, and final run must not
  claim completion.

## Scenario: guardrail/dependency ordering rejection

- Example: reducer spawned before mapper ids/roster recorded, or shard spawned
  before manifest exists.
- Follow `nextStep`/`requiredTool` to write the missing state/roster (from
  actual live ids), update meta phase if required, then retry once. Do not
  spawn "just in case" duplicates or fabricate ids.

## Scenario: catalog/cost/cap errors

- `CATALOG_NO_MATCH`/`MODEL_*`: refresh catalog with
  `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` or
  `discover`; fix profile/match or report.
- `COST_TIER_EXCEEDED`: choose allowed route/report; never frontier silently.
- `CAP_EXCEEDED`: run shards in bounded waves (spawn subset, wait settle, spawn
  next) or reduce shard count; do not spawn around caps.
- `MAX_DEPTH_EXCEEDED`: keep mappers/reducer flat under coordinator; report.

## Scenario: worktree integration conflict

- Only relevant for isolated worker edits. Stop integration; do not force
  merge. Request revision from the worker, discard via
  `agent_integrate({ participantId, strategy: "discard" })`, or fail/cleanup/
  report. Use `agent_diff` before integration and dry-run `agent_integrate`
  first.

## Scenario: context loss / compaction

- Reload `skill_load({ "name": "dirijen-recipe-map-reduce" })`,
  `skill_load({ "name": "dirijen-agent" })`, then read meta, manifest, roster,
  shard/reduced/result keys, and `agent_status` to reconstruct which mappers/
  reducer are live.

## Scenario: abort or user cancellation

1. Stop spawning retries/waves.
2. Cancel active mappers/reducer with reason `"map-reduce_aborted"`,
   `cascade: true`.
3. Record partial result state (completed/failed/missing shards), emit
   `recipe.map-reduce.aborted`.
4. Close run `failed`/`cancelled`, report partial outcome.
