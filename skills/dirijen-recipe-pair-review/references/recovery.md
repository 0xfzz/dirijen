# Pair Review — Recovery Guide

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. Follow `nextStep`/`requiredTool`; reload `skillUri` with
   `skill_load({ "name": "dirijen-recipe-pair-review" })` or
   `agent_guide({ "recipe": "pair-review" })`.
3. Refresh live state before changing course:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   ```

4. Never bypass authority, cost, caps, CAS, worktrees, or deadline guards.

## Scenario: ask or permission escalation

- Coder or reviewer asks via `agent_ask`; `agent_wait` returns
  `message.question`/`attention.escalated` or the host wakes the coordinator.
- Read pending options via `agent_inbox`/`agent_status`, then:

  ```js
  agent_reply({ messageId: "<messageId>", option: "<optionId>" })
  agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
  ```

- Use a valid option id when options exist; invalid options fail with
  `INVALID_STATE`. Escalations with `delegatedAllowed: false` need
  coordinator/human authority; never fake permission. Participants cannot
  answer their own escalations (`UNAUTHORISED`).
- Resume waiting with the returned `headSeq` or end your turn.

## Scenario: `timed_out`

- Inspect `agent_status` for coder/reviewer state, `turnCount`, report.
- If still working, end turn (expect wakeup) or one new bounded wait after
  checking deadline. If waiting with no instruction, send a concise instruction
  once; do not spam.
- If deadline expired, abort/cleanup and close run failed/cancelled.

## Scenario: coder fails, blocks, or cannot produce worktree

- Read coder state/report. If blocked on an external dependency, relay/answer
  ask or report blocked; do not proceed to review.
- If failed/cancelled: cancel any active reviewer, record failure, close run
  failed/cancelled, report.
- `WORKTREE_UNAVAILABLE` for coder: ensure spawn used `workspaceMode:
  "isolated"` in a git repo with at least one commit and workspace port
  enabled. If environment is non-git, report; do not fake an isolated review.
- Never silently retry the coder with another model; if user approves a re-run,
  use a fresh idempotency key and keep old record.

## Scenario: reviewer cannot inspect sibling diff

- Check reviewer spawn has `workspaceMode: "readonly"`,
  `fromParticipantId: "<coderId>"`, and `inspectParticipantIds: ["<coderId>"]`.
- Verify coder completed and has an isolated worktree lease; `agent_diff`
  returns `{ stat, patch, untracked }`. On `WORKTREE_UNAVAILABLE` or
  `UNAUTHORISED`, fix the reviewer brief/grants or report; reviewer must not
  edit the coder worktree or fall back to guessing.
- Reviewer should use `agent_diff({ participantId: "<coderId>" })` and report
  `blocked` if it truly cannot inspect.

## Scenario: missing or malformed verdict

- Read `agent_state({ action: "get", key: "{{state_prefix}}:verdict:round:<r>",
  rootId: "{{root_id}}" })`.
- If missing/invalid (`approved` not boolean, empty notes):
  - If reviewer is still live, send a focused instruction to write the verdict
    key per contract `{ approved: boolean, notes, issues? }` and report; wait
    boundedly.
  - If reviewer terminal and cannot fix, do not treat as approved. Fail the
    round/run or apply guardrail `nextStep`; report.
- Do not write a verdict on the reviewer's behalf that claims they approved;
  coordinator may record an override only if explicitly authorized by user and
  clearly marked.

## Scenario: reviewer rejects

- `approved: false` with `notes`, and `round < maxRounds`: send revision
  instruction to coder with notes (`agent_send`), wait coder terminal, re-diff
  with `agent_diff`, spawn a new distinct reviewer (`reviewer-r<round+1>`) with
  the new diff excerpt, update roster/meta, and wait.
- `approved: false` and rounds exhausted: do not integrate. Discard coder
  worktree via `agent_integrate({ participantId: "<coderId>", strategy:
  "discard" })`, cancel active participants, close run `failed`, report.
- Never force integration after rejection.

## Scenario: integration conflict or worktree integration failure

- `WORKTREE_CONFLICT` on dry-run or real `agent_integrate`: stop; do not force
  merge. Options: request revision from coder with conflict notes and re-review
  (if rounds remain), discard via strategy `discard`, or fail/cleanup/report.
- Keep worktree only if follow-up inspection planned (`keepWorktree`/
  `keepConflict`); otherwise let cleanup apply. Never push remote.

## Scenario: guardrail phase/argument rejection

- Follow `nextStep`/`requiredTool` exactly (e.g. record/verify verdict before
  revision or integration; update meta phase). Do not call another tool to
  bypass or retry unchanged arguments.
- Reload `skillUri` if present.

## Scenario: catalog/profile selection problems

- `CATALOG_NO_MATCH` for reviewer with `excludeProfiles: [coderProfileId]`
  means no distinct review profile: broaden capabilities, adjust allowed tier,
  or report gap. Do not reuse the coder's profile as reviewer.
- `COST_TIER_EXCEEDED`: choose allowed profile/report; never silently use
  frontier.

## Scenario: context loss / compaction

- Reload `skill_load({ "name": "dirijen-recipe-pair-review" })`,
  `skill_load({ "name": "dirijen-agent" })`, then read meta, roster, verdicts,
  result, and `agent_status` to reconstruct round state.

## Scenario: abort or user cancellation

1. Stop spawning/review rounds.
2. Cancel active coder/reviewer with reason `"pair-review_aborted"` and
   `cascade: true`.
3. Discard unapproved coder worktree if required by policy
   (`agent_integrate({ participantId: "<coderId>", strategy: "discard" })`).
4. Record result status `failed`/`cancelled`, close run, and report.
