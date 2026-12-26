# Orchestrator — Integration and Cleanup

Use this reference before reviewing diffs, integrating worktrees, cancelling
workers, or closing the run.

## Pre-integration checklist

- Confirm every completed worker has:
  - terminal state `completed`,
  - a report and structured output at `{{state_prefix}}:task:<taskId>`,
  - diff reviewed against the task acceptance criteria.
- Confirm any still-active workers are intentionally waiting or will be
  cancelled; do not close a run with unknown active work unless aborting.
- Refresh the roster/status:

  ```js
  agent_status({ rootId: "{{root_id}}" })
  agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:task:" })
  ```

- Ensure guardrail phase/state (`{{state_prefix}}:meta`) reflects review before
  integration. Follow any `nextStep`/`requiredTool` corrective payload.

## Diff review

```js
agent_diff({ participantId: "<idOrName>", stat: true })
agent_diff({ participantId: "<idOrName>", stat: false })
```

Returns `{ stat, patch, untracked }`. Check:

- expected files touched, no unrelated/generated junk,
- untracked files that must be included or cleaned up,
- acceptance criteria/tests documented in the report,
- no remote git pushes occurred.

If the call returns `WORKTREE_UNAVAILABLE`, the participant has no isolated
worktree/lease or the workspace port is unavailable; do not invent or
hand-edit another workspace.

## Staged integration

Pre-check every completed isolated worktree before performing real integration:

```js
agent_integrate({ participantId: "<idOrName>", strategy: "merge", dryRun: true })
```

If the dry run is clean, integrate in dependency order:

```js
agent_integrate({
  participantId: "<idOrName>",
  strategy: "merge",
  dryRun: false,
  keepWorktree: false
})
```

Strategies:

| Strategy | When to use |
|---|---|
| `merge` | Default for isolated worker branches when the merge applies cleanly. |
| `patch` | When patch application is preferred by repo policy/harness. |
| `cherry-pick` | When only the worker's commit range should land. |
| `discard` | Explicitly reject/abandon the worktree without merging. |

Options: `dryRun` (pre-check only), `keepConflict`/`keepWorktree` (retain
worktree/conflict state for follow-up inspection). On `WORKTREE_CONFLICT`:

1. Stop integrating further worktrees.
2. Do not force the merge or retry the same call unchanged.
3. Either send conflict notes to the worker for a revision round, discard the
   work, or close the run as failed and report conflict details.

## Cleanup and closure

- Cancel still-active workers on abort/failure:

  ```js
  agent_cancel({ participantId: "<idOrName>", reason: "orchestrator_aborted", cascade: true })
  ```

- On normal completion cancel leftover waiting peers with reason
  `"orchestrator_finished"` (no cascade needed unless they have children).
- Persist final state:

  ```js
  agent_state({
    action: "put",
    key: "{{state_prefix}}:result",
    rootId: "{{root_id}}",
    value: {
      status: "completed",
      integrated: [{ participantId: "<id>", status: "integrated" }],
      failed: [],
      summary: "<verified final result>"
    }
  })
  ```

- Update and close the run on every exit path:

  ```js
  agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
  agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
  ```

  Close states: `completed` (required work done/intentionally discarded),
  `failed` (required task failed or integration conflict), `cancelled`
  (aborted by user/coordinator).

- Leave worktrees only when `keepWorktree` was intentional; otherwise let the
  server clean up on integration/discard. Do not delete branches or reset the
  main workspace manually.
- Final user report: outcome, what changed, integration/discard status,
  unresolved failures/blockers, and state keys for traceability.
