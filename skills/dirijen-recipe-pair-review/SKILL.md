---
name: dirijen-recipe-pair-review
description: "Use when implementing a change with a coder in an isolated worktree and an independent sibling reviewer in a readonly worktree, running review rounds with structured verdicts, revising on rejection, and integrating only approved work."
---

# Dirijen Recipe — Pair Review

Coordinate a coder and an independent sibling reviewer. The coder works in an
isolated worktree; the reviewer inspects that exact worktree (readonly, sibling
diff access) and writes a structured verdict per round. The coordinator drives
revision rounds, integrates only approved work, discards rejected work, and
closes the run on every exit path.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}`

If a live value is empty or `none`, use ids returned by the creation step;
keep one run/root and consistent roles/names across rounds.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root and meta (task, maxRounds, integrateStrategy, recipe version) persisted.
- [ ] Coder spawned in isolated worktree via catalog; coder asks handled; terminal state verified.
- [ ] Diff captured (`stat` + patch/untracked) before each reviewer round.
- [ ] Reviewer uses distinct profile, readonly stack (`fromParticipantId`), and `inspectParticipantIds` including coder.
- [ ] Verdict `{{state_prefix}}:verdict:round:<r>` exists with boolean `approved` and notes; missing verdict never treated as approved.
- [ ] Rejection triggers revision only while `round < maxRounds`; otherwise discard.
- [ ] Waits bounded and ask-aware; every pending question/escalation answered.
- [ ] Approved work dry-run integrated (conflicts never forced) or rejected work discarded; active participants cancelled; run closed on every path; user report includes approval/rounds/diff.

## Guardrails and authority

Recipe-aware server guardrails validate phases/arguments and persist recipe
id/version/digest in run metadata and `{{state_prefix}}:meta`. Malformed
transitions return an MCP `isError: true` result with JSON:

```json
{
  "code": "INVALID_STATE",
  "message": "verdict for round 1 is missing before revision round 2 or integration",
  "nextStep": "Ensure the reviewer wrote {{state_prefix}}:verdict:round-1, then send revision notes to the coder.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-pair-review/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool`; reload `skillUri` with
`skill_load({ "name": "dirijen-recipe-pair-review" })` or
`agent_guide({ "recipe": "pair-review" })` when needed. Never bypass a
guardrail with another tool or retry unchanged arguments. Guardrails are
corrective only and never grant authority; catalog/model/cost checks, caps,
scopes, CAS versions, worktree leases, and deadlines remain enforced
server-side.

## Role routing

- **Coordinator / lead**: follow the ordered procedure below. Own run, coder/
  reviewer spawns, waits, asks, round control, integration/discard, cleanup,
  closure.
- **Coder**: follow your brief and `references/coder-protocol.md`. Implement in
  the isolated worktree, request revisions when prompted, write output/artifacts,
  and report. Do not spawn/integrate/close the run.
- **Reviewer**: follow your brief and `references/reviewer-protocol.md`. Inspect
  the coder's sibling worktree/diff (readonly), write the verdict state key
  `{{state_prefix}}:verdict:round-<n>`, and report. Do not edit the coder's
  worktree or integrate/close the run.

## Coordinator procedure

### 1. Confirm or create the run

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "pair-review",
  title: "<task slice, max 120 chars>",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    skillDigest: "<digest if available>",
    maxRounds: 1,
    integrateStrategy: "merge"
  }
})
```

Use the returned `id` as run/root id. Initialize state:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    phase: "setup",
    task: "<task>",
    maxRounds: 1,
    roundsRun: 0,
    integrateStrategy: "merge",
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
```

### 2. Spawn the coder in an isolated worktree

Route via catalog (implement capability, `standard` by default; never frontier
unless explicitly required/authorized):

```js
agent_catalog({
  action: "recommend",
  capabilities: ["implement"],
  maxCostTier: "standard",
  cwd: "{{cwd}}"
})
agent_spawn({
  match: { capabilities: ["implement"], maxCostTier: "standard" },
  role: "implementer",
  name: "coder",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "isolated",
  maxCostTier: "standard",
  idempotencyKey: "pair:{{run_id}}:coder",
  meta: { recipe: "pair-review", role: "coder" },
  brief: [
    "<complete task, acceptance criteria, constraints>",
    "Work only in your isolated worktree. Do not push to remote git origins.",
    "Post milestones with agent_progress; ask coordinator with agent_ask when blocked.",
    "Before finishing, report outcome and files changed with agent_report."
  ].join("\n")
})
```

Record the coder id/profileId/workspace in `{{state_prefix}}:roster`:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:roster",
  rootId: "{{root_id}}",
  value: {
    coder: { participantId: "<coderId>", profileId: "<profileId>", workspaceMode: "isolated" }
  }
})
```

If the coder asks a question or requests permission, handle it via
`agent_inbox` / `agent_reply` (below) and continue.

### 3. Wait for coder completion (ask-aware, bounded)

After dispatch, **end your turn** and expect wakeups, or wait boundedly inside
the turn. Always include ask event types or rely on the always-interrupting
ask behavior:

```js
agent_wait({
  afterSeq: 42,
  rootId: "{{root_id}}",
  subjectId: "<coderId>",
  types: ["participant.settled", "message.question", "attention.escalated"],
  timeoutMs: 60000
})
```

When woken/interrupted:

```js
agent_status({ rootId: "{{root_id}}" })
agent_inbox({ status: ["pending"], markDelivered: true })
agent_reply({ messageId: "<messageId>", option: "<optionId>" })
agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
```

- `agent_wait` interrupts immediately on any `message.question` or
  `attention.escalated` in the run. Answer every pending ask (permissions
  included) before waiting again. `delegatedAllowed: false` escalations require
  coordinator/human authority.
- Loop until coder is terminal (`completed`/`failed`/`cancelled`). On
  `timed_out`, check status and deadline; see
  `references/retry-and-deadlines.md`.
- If coder `failed`/`cancelled`: do not proceed to review; cleanup/cancel any
  active participants, record failure state, close the run `failed`/`cancelled`,
  and report.

### 4. Capture the diff

```js
agent_diff({ participantId: "<coderId>", stat: true })
agent_diff({ participantId: "<coderId>", stat: false })
```

Check files changed, patch quality, untracked files, and that acceptance
criteria are met. If `WORKTREE_UNAVAILABLE`, verify the coder has an isolated
lease and workspace port; do not fabricate a reviewer diff. Record a round
summary if useful:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:diff:round:1",
  rootId: "{{root_id}}",
  value: { round: 1, coderId: "<coderId>", stat: "<diff stat>", untracked: [] }
})
```

### 5. Spawn the independent sibling reviewer

Choose a distinct catalog profile (`excludeProfiles: [coderProfileId]`), give
the reviewer readonly access stacked on the coder's worktree, and grant sibling
diff inspection via `inspectParticipantIds`:

```js
agent_catalog({
  action: "recommend",
  capabilities: ["code-review"],
  maxCostTier: "standard",
  excludeProfiles: ["<coderProfileId>"],
  cwd: "{{cwd}}"
})
agent_spawn({
  match: {
    capabilities: ["code-review"],
    maxCostTier: "standard",
    excludeProfiles: ["<coderProfileId>"]
  },
  role: "reviewer",
  name: "reviewer",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "readonly",
  fromParticipantId: "<coderId>",
  inspectParticipantIds: ["<coderId>"],
  maxCostTier: "standard",
  idempotencyKey: "pair:{{run_id}}:reviewer:round:1",
  meta: { recipe: "pair-review", round: 1, reviewedParticipantId: "<coderId>" },
  brief: [
    "Review implementation Round 1/1 by <coderAddress>.",
    "Use agent_diff({ participantId: \"<coderId>\" }) to inspect the sibling diff.",
    "Write verdict to run state key {{state_prefix}}:verdict:round:1 as {\"approved\": true|false, \"notes\": \"...\"}.",
    "Do not edit files. Report via agent_report when done.",
    "<diff stat and patch excerpt (truncate large patches)>"
  ].join("\n")
})
```

- Name later-round reviewers `reviewer-r<round>` so names stay unique in the run.
- Update the roster state with reviewer id/name/profileId.
- Treat the reviewer as read-only; it must not modify the coder's worktree.

### 6. Await reviewer and read the verdict

Wait for reviewer terminal state with the same bounded, ask-aware wait
(`subjectId: "<reviewerId>"`, types include ask events), answering any pending
questions/escalations by `agent_reply`. Then read the structured verdict:

```js
agent_state({ action: "get", key: "{{state_prefix}}:verdict:round:1", rootId: "{{root_id}}" })
```

Verdict contract:

```json
{ "approved": false, "notes": "Actionable issue: ..." }
```

- `approved === true`: stop the review loop; proceed to integration (or finish
  cleanly if no integration strategy was requested).
- `approved === false` and `round < maxRounds`: send revision notes to the
  coder (which may resume a completed coder via a new instruction):

  ```js
  agent_send({
    to: "<coderId>",
    kind: "instruction",
    onBusy: "queue",
    body: "Revision round 2: <notes>. Update your isolated worktree and report when done."
  })
  ```

  Then wait for coder terminal again, re-capture diff (`agent_diff`), spawn the
  next distinct reviewer (`reviewer-r2`) with the new diff excerpt, and repeat.
- `approved === false` and rounds exhausted: do not integrate; go to cleanup
  (discard strategy).
- Missing/malformed verdict: follow guardrail `nextStep`/`requiredTool` or
  `references/recovery.md`; never treat a missing verdict as approved. You may
  ask the reviewer to write the verdict key and report, or fail the round.

### 7. Integrate or discard, then clean up and close

If approved and an integration strategy is configured (default `merge`; also
`patch`/`cherry-pick`), pre-check then integrate the coder worktree:

```js
agent_integrate({ participantId: "<coderId>", strategy: "merge", dryRun: true })
agent_integrate({ participantId: "<coderId>", strategy: "merge", dryRun: false, keepWorktree: false })
```

If rejected/rounds exhausted, discard the coder worktree:

```js
agent_integrate({ participantId: "<coderId>", strategy: "discard" })
```

On `WORKTREE_CONFLICT`: stop; do not force merge. Request a revision or fail the
run, record conflict details, and report.

Cancel any still-active participants (reviewer/coder waiting):

```js
agent_cancel({ participantId: "<idOrName>", reason: "pair-review_finished", cascade: false })
```

Record final result and close the run on every path:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:result",
  rootId: "{{root_id}}",
  value: {
    approved: true,
    roundsRun: 1,
    integration: { strategy: "merge", status: "integrated" },
    diffStat: "<stat>",
    summary: "<summary>"
  }
})
agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

Close state: `completed` when approved and integrated (or approved without an
integration strategy), `failed` when not approved after rounds, coder/reviewer
failed, or integration conflicted; `cancelled` for abort. On abort, cancel
active participants with `reason: "pair-review_aborted"` and `cascade: true`,
persist partial result, close run, and report.

Report to the user: approval verdict, rounds, diff summary, integration or
discard result, and state keys.

## State and event conventions

| Key / event | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, phase: "setup" \| "coding" \| "reviewing" \| "revising" \| "integrating" \| "closed", task, maxRounds, roundsRun, integrateStrategy, startedAt, deadlineAt? }` |
| `{{state_prefix}}:roster` | `{ coder: { participantId, profileId, workspaceMode }, reviewer?: { participantId, name, profileId, round } }` |
| `{{state_prefix}}:diff:round:<r>` | `{ round, coderId, stat, untracked? }` (optional summary of `agent_diff`) |
| `{{state_prefix}}:verdict:round:<r>` | Required reviewer verdict: `{ approved: boolean, notes: string, issues?: string[], artifacts?: [{ label, path }] }` |
| `{{state_prefix}}:result` | `{ approved, roundsRun, integration: { strategy, status }, diffStat, summary }` |
| `recipe.pair-review.<event>` | Emitted with `agent_event_emit({ type: "recipe.pair-review.round.completed" \| "recipe.pair-review.integrated" \| "recipe.pair-review.aborted", rootId: "{{root_id}}", data: { ... } })`; only registered `recipe.*` namespace types are accepted. |

## References at action gates

- Before retrying any failed call or handling an `isError` payload: load
  `references/error-codes.md`.
- Before extending waits/deadlines or handling timeouts/retries: load
  `references/retry-and-deadlines.md`.
- On ask interruption, failed/stalled coder or reviewer, missing verdict, or
  abort/conflict recovery: load `references/recovery.md`.
- When writing the coder brief or debugging coder behavior: load
  `references/coder-protocol.md`.
- When writing the reviewer brief/verdict contract or debugging reviews: load
  `references/reviewer-protocol.md`.
