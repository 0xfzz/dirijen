# Workflow — Recovery Guide

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. Follow `nextStep`/`requiredTool`; reload `skillUri` with
   `skill_load({ "name": "dirijen-recipe-workflow" })` or
   `agent_guide({ "recipe": "workflow" })`.
3. Refresh live state:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   ```

4. Reconcile step records/graph before retrying; never bypass authority, cost,
   caps, CAS, worktree, or deadline checks.

## Scenario: ask or permission escalation interrupts a wait

- `agent_wait` returns `message.question`/`attention.escalated`, or the host
  wakes the coordinator.
- Answer all pending asks by message id:
  `agent_reply({ messageId, option })` when options exist, else
  `agent_reply({ messageId, answer, detail })`.
- Permission escalations with `delegatedAllowed: false` require coordinator or
  human authority; a participant cannot answer its own escalation
  (`UNAUTHORISED`).
- Resume the wait with the returned `headSeq` or end the turn.

## Scenario: `timed_out`

- Inspect `agent_status` for each active step worker (state, `turnCount`,
  report) and pending inbox.
- Answer pending asks. If a worker is still running, end turn (expect wakeup)
  or perform one new bounded wait after checking the deadline.
- If a worker is `waiting` with no instruction, send a concise instruction
  with `agent_send({ to, kind: "instruction", body, onBusy: "queue" })`; do
  not spam or shell `sleep`.
- If the deadline expired, abort/cleanup and close the run failed/cancelled.

## Scenario: dependent step spawned too early / guardrail rejection

- Guardrail likely expects predecessor success record under
  `{{state_prefix}}:step:<depStepId>` and/or updated phase in
  `{{state_prefix}}:meta`.
- Follow `nextStep`/`requiredTool`; write the missing record from actual
  verified worker result, then retry the spawn once.
- Never spawn a dependent "just in case" or fabricate a predecessor success.

## Scenario: step worker fails or blocks

- Read worker state/report and `{{state_prefix}}:step:<stepId>` record.
- If `blocked` on an external dependency: answer its ask if possible, or mark
  step blocked/failed and surface to user; do not claim the workflow
  completed.
- If `failed`:
  - with `onFailure: "stop"` (or dependents requiring success), fail/abort
    dependents, cancel active workers, record failed steps, close run `failed`;
  - with `onFailure: "continue"`, record the failure and continue only steps
    that are allowed to run; downstream briefs must be told the dependency
    failed (consume partial/absent output explicitly).
- Do not silently re-run a failed deterministic step with another model. If a
  retry is authorized, use a fresh idempotency key and keep prior record until
  new record succeeds.

## Scenario: missing/invalid step output

- Required state record `{{state_prefix}}:step:<stepId>` missing or missing
  `{ stepId, status, participantId, summary }`.
- If worker is live, send a focused instruction to write the output/report;
  wait boundedly.
- If worker is terminal and cannot produce it, mark the step failed with the
  reason and apply failure policy; never fabricate output for downstream
  briefs.

## Scenario: resume after interruption

- Read `agent_run({ action: "get", id: "{{run_id}}" })`,
  `{{state_prefix}}:definition`, step records under
  `{{state_prefix}}:step:` (and legacy prefix if applicable), and live
  `agent_status`.
- Treat `status: "succeeded"` records as complete; skip re-spawning them and
  pass their summaries/outputs to newly ready steps.
- Reconcile `running`/`waiting` workers from live status; do not duplicate
  in-flight steps. See `references/dag-and-resume.md`.

## Scenario: worktree unavailable or integration conflict

- `WORKTREE_UNAVAILABLE`: check that isolated/readonly step requested a
  worktree, cwd is a git repo with a commit, and workspace port is enabled.
  Switch non-git steps to `shared` or report.
- `WORKTREE_CONFLICT`: stop integration; do not force. Request revision from
  the step worker, discard the worktree (`strategy: "discard"`), or fail the
  workflow and report. For stacked steps, ensure topological integration
  order (`agent_diff` then `agent_integrate` dry run then real integration).

## Scenario: catalog/cost/cap errors

- `CATALOG_NO_MATCH`/`MODEL_*`: refresh catalog with
  `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` or
  `discover`; fix profile/match or report.
- `COST_TIER_EXCEEDED`: choose an allowed profile or report; never use
  `frontier` without explicit authorization.
- `CAP_EXCEEDED`/`MAX_DEPTH_EXCEEDED`: reduce ready batch, wait for slots to
  free, or fail/report; never spawn around caps.

## Scenario: context loss / compaction

- Reload `skill_load({ "name": "dirijen-recipe-workflow" })`,
  `skill_load({ "name": "dirijen-agent" })`, and the step records/definition
  from state, then resume from the next ready batch.

## Scenario: abort or user cancellation

1. Stop scheduling steps.
2. Cancel active workers:
   `agent_cancel({ participantId: "<id>", reason: "workflow_aborted", cascade: true })`.
3. Record result state with status `failed` or `cancelled`, completed/failed
   steps, and unresolved steps.
4. Close run: `agent_run({ action: "close", id: "{{run_id}}", state: "failed" | "cancelled" })`.
5. Report partial outcome and what remains to resume.
