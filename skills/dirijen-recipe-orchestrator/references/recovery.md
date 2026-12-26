# Orchestrator — Recovery Guide

Use this reference when a call fails, a wait is interrupted, a worker stalls,
or the run must be recovered or aborted.

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. If `nextStep`/`requiredTool` is present, perform it exactly; reload
   `skillUri` with `skill_load({ "name": "dirijen-recipe-orchestrator" })` or
   `agent_guide({ "recipe": "orchestrator" })`.
3. Refresh state before changing course:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   ```

4. Follow the matching scenario below; never bypass authority/cost/worktree/
   deadline checks.

## Scenario: ask or permission escalation interrupts a wait

- `agent_wait` returns events including `message.question` or
  `attention.escalated`, or you are woken by the host.
- Answer **every** pending ask by message id:
  `agent_reply({ messageId, option })` when options exist, otherwise
  `agent_reply({ messageId, answer, detail })`.
- Permission requests are `attention.escalated`; if `delegatedAllowed: false`,
  escalate to the coordinator/human rather than answering with fake authority.
- A participant cannot answer its own escalation (`UNAUTHORISED`); route it to
  the coordinator.
- After replies, advance the wait cursor to returned `headSeq` and continue or
  end your turn.

## Scenario: `timed_out` from wait/ask/inbox

- The bounded wait expired; it does not mean workers failed.
- Inspect `agent_status` and `agent_inbox({ status: ["pending"] })`.
- If asks are pending, reply to them now.
- If workers are still running, either end your turn (expect wakeup) or make
  one new bounded wait (`timeoutMs` <= 300000) after checking the run deadline.
- If the deadline is reached, run the abort/cleanup sequence and close the run.

## Scenario: worker stalled or silent

- Check `agent_status` for state (`queued`, `running`, `waiting`, `blocked`,
  `completed`, `failed`, `cancelled`), `turnCount`, and last report.
- If `running` for a long time, do not duplicate it; wait boundedly or cancel
  with reason and report the stall.
- If `waiting` with no instruction, send a clear instruction:
  `agent_send({ to: "<nameOrId>", body: "<next step>", onBusy: "queue" })`.
- If `blocked`, read its pending question via inbox/status and reply or
  escalate.
- If `failed`/`cancelled`, decide whether dependent tasks can still run (per
  dependency policy) or the run must fail. Record the failure in state.

## Scenario: guardrail rejects a phase/transition

- Example: integration attempted before task outputs were recorded, or spawn
  metadata missing.
- Read `nextStep`/`requiredTool`; for example record outputs under
  `{{state_prefix}}:task:<taskId>` with `agent_state` and update
  `{{state_prefix}}:meta`/phase before retrying `agent_integrate`.
- Do not write alternate keys or call `agent_integrate`/`agent_spawn` in a
  loop. If the guardrail supplies `skillUri`, reload the skill.

## Scenario: spawn/catalog failures

- `CATALOG_NO_MATCH`/`MODEL_NOT_*`: refresh with
  `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` or
  `discover`; fix profile/match or report the gap.
- `COST_TIER_EXCEEDED`: choose an allowed catalog route or report the budget
  limit; never choose `frontier` without explicit authorization.
- `CAP_EXCEEDED`/`MAX_DEPTH_EXCEEDED`: reduce fan-out, reuse existing workers,
  or fail/report. Do not spawn around caps.
- Duplicate/uncertain spawn: check `{{state_prefix}}:roster` and
  `agent_status`; retries must reuse the same `idempotencyKey` so the server
  deduplicates.

## Scenario: missing or malformed worker output

- Required output key `{{state_prefix}}:task:<taskId>` missing or violates the
  contract `{ taskId, participantId, status, summary, ... }`.
- Send a focused revision instruction to the worker (if live) with
  `agent_send`; wait boundedly or let wakeup fire.
- If the worker cannot fix it or is terminal, record the task failed, honor
  dependent failure policy, and report; do not fabricate a completed output.

## Scenario: worktree unavailable or integration conflict

- `WORKTREE_UNAVAILABLE`: verify `workspaceMode: "isolated"` was requested,
  cwd is a git repo with at least one commit, and the workspace port is
  enabled. For non-git/shared work, switch to `shared` on a new spawn (respect
  caps) or report the limitation.
- `WORKTREE_CONFLICT`: stop integration. Do not force a merge or retry the
  same integrate call. Options:
  1. Request revision from the worker with conflict notes, wait for settle,
     re-run `agent_integrate({ ..., dryRun: true })`.
  2. Discard the work with
     `agent_integrate({ participantId, strategy: "discard" })`.
  3. Mark run failed, cancel active workers, and report conflict details.
- Keep worktrees (`keepWorktree: true`) only when a follow-up review/fix is
  planned; otherwise let normal cleanup apply.

## Scenario: wrong run/root or stale state

- `TARGET_IN_OTHER_RUN`: a session/participant is bound to another run. Do
  not steal it; report and use a fresh session or ask the user.
- Stale `{{state_prefix}}:roster`/plan after compaction or crash: re-read
  `agent_run({ action: "get", id: "{{run_id}}" })`,
  `agent_status({ rootId: "{{root_id}}" })`, and state list; reconcile ids
  from live status rather than trusting stale local notes.
- Context lost/compacted: reload `dirijen-recipe-orchestrator`,
  `dirijen-agent`, and `references/*.md` via `skill_load`/`agent_guide`.

## Scenario: abort or user cancellation

1. Stop dispatching new work.
2. Cancel active workers:
   `agent_cancel({ participantId: "<idOrName>", reason: "orchestrator_aborted", cascade: true })`.
3. Write `{{state_prefix}}:result` with status `failed` or `cancelled`, what
   completed, what was left unresolved, and any worktree paths kept.
4. Close the run: `agent_run({ action: "close", id: "{{run_id}}", state:
   "failed" | "cancelled" })`.
5. Report clearly to the user; do not present partial/failed work as done.
