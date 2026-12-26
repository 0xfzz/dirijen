# Workflow — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-workflow/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool` first. Reload the named
skill via `skill_load({ "name": "dirijen-recipe-workflow" })` or
`agent_guide({ "recipe": "workflow" })` when `skillUri` is present or guidance
is missing. Guardrails validate phases/arguments but never grant authority:
catalog readiness, model binding, cost ceilings, caps/depth, scopes, CAS
versions, worktree leases, and deadlines remain enforced server-side.

## Error table

| Code | Typical workflow cause | Action |
|---|---|---|
| `UNAUTHORISED` | Non-coordinator tried to create a run/spawn/integrate; participant answered its own escalation or out-of-scope target; `delegatedAllowed: false` escalation answered without authority. | Stop; report to coordinator/user. Never retry with another identity/model or forged role. |
| `LEASE_REVOKED` | Worker/coordinator lease revoked/expired after cancel/host restart. | Stop using that lease; inspect status; recover only through allowed coordinator action. |
| `INVALID_STATE` | Spawning a dependent before prerequisites succeed, cyclic/unsatisfiable DAG, missing step definition/record, invalid `state`/`onDepFailure`/option, guardrail phase mismatch. | Read `nextStep`/`requiredTool`; fix graph order/arguments and call the required tool. Do not retry unchanged. |
| `CAP_EXCEEDED` | Max concurrent participants, participants total, turns, or messages reached. | Reduce ready-batch size, reuse existing workers where appropriate, or fail/report; never spawn around the cap. |
| `MAX_DEPTH_EXCEEDED` | Step tried to spawn nested agents past `maxDepth`. | Keep workflow flat at the coordinator level; report the limit. |
| `COST_TIER_EXCEEDED` / `CATALOG_NO_MATCH` / `MODEL_REQUIRED` / `MODEL_NOT_FOUND` / `MODEL_NOT_CATALOGED` | No ready profile match, unknown profile/model, unauthorized cost tier. | Refresh `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `discover`/`recommend`; adjust within budget or report. Never silently switch to frontier or an uncataloged model. |
| `PARTICIPANT_NOT_FOUND` | Step record points to a missing/cancelled participant; typo in dependency/participant id. | Refresh `agent_status({ rootId: "{{root_id}}" })` and step records; fix dependency participant ids; use live ids. |
| `MESSAGE_NOT_FOUND` | Replying to an unknown/expired ask id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status`; reply to pending message ids only. |
| `VERSION_CONFLICT` | CAS write to step/result/meta state used stale `expectedVersion`. | Re-read key with `agent_state({ action: "get", ... })`; retry with current version only when safe. Do not overwrite another writer's record. |
| `TARGET_IN_OTHER_RUN` | Attaching/controlling a session or participant already bound to another run. | Stop; report; use a new session/participant or resolve from live status. |
| `WORKTREE_UNAVAILABLE` | Isolated/readonly step without usable git worktree/workspace port; non-git cwd or git failure. | Use `workspaceMode: "shared"` for non-git work or report the environment gap; do not invent leases. |
| `WORKTREE_CONFLICT` | Integrating stacked/isolated step worktrees conflicted. | Stop integration; do not force merge. Request revision from the step worker, discard rejected worktree, or fail and report. |
| `timed_out` | Bounded wait/ask/inbox expired before step settlement/answer. | Treat wait as expired, not step failure. Inspect status/inbox, answer pending asks, advance cursor, then end turn or make one new bounded wait per policy. Never shell `sleep` or tight-loop. |

## Guardrail and failure policy failures

- If a guardrail rejects a step transition, follow `nextStep`/`requiredTool`
  (for example record the missing predecessor step record or update meta phase)
  before retrying the spawn/integrate call.
- Follow `onFailure` policy exactly: `"stop"` aborts dependents; `"continue"`
  records the failed step but allows dependents to proceed only as designed.
  Do not silently flip policy to hide a failure.
- If `skillUri` is provided, reload the skill before continuing.

## CLI fallback exit codes

For the compact CLI fallback surface: `0` ok; `2` invalid state/catalog/model
or not found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree
conflict/CAS `VERSION_CONFLICT`/`TARGET_IN_OTHER_RUN`. Apply the actions above.
