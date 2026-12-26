# Orchestrator — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-orchestrator/SKILL.md"
}
```

Always parse the payload and follow `nextStep` / `requiredTool` first. Reload
the skill named by `skillUri` via
`skill_load({ "name": "dirijen-recipe-orchestrator" })` or
`agent_guide({ "recipe": "orchestrator" })` when guidance is missing or after
compaction. Guardrails are corrective only and never grant authority: catalog
readiness, model binding, cost ceilings, caps/depth, scopes, CAS versions,
worktree leases, and deadlines remain enforced server-side.

## Error table

| Code | Typical cause | Orchestrator action |
|---|---|---|
| `UNAUTHORISED` | Missing/attenuated scope, non-coordinator attempted privileged call, participant answered its own escalation or `delegatedAllowed: false`, cross-root address. | Stop. Do not retry with another identity/model/token. Report to the user/coordinator; narrow the task or ask the authority holder. |
| `LEASE_REVOKED` | Session/participant lease was revoked or expired (host restart, cancellation, takeover). | Stop using that participant. Inspect `agent_status`; report/recover only through coordinator action if allowed. |
| `INVALID_STATE` | Bad argument, illegal participant/run transition, unknown method/event type, malformed guardrail phase, invalid option/outcome. | Read `nextStep`/`requiredTool`; fix the phase/argument and make the required call. Do not retry unchanged input. |
| `CAP_EXCEEDED` | `maxParticipants`, `maxConcurrent`, `maxMessagesPerRoot`, `maxTurnsPerParticipant`, or run caps reached. | Reduce fan-out, reuse waiting/completed workers, or stop. Never spawn around the cap. |
| `MAX_DEPTH_EXCEEDED` | Nested spawning exceeded `maxDepth`. | Flatten work into the current coordinator level or report; do not request deeper nesting. |
| `COST_TIER_EXCEEDED` | Requested `maxCostTier`/profile exceeds caller ceiling or authorized tier. | Choose an allowed catalog profile or report the budget limit; never silently escalate to `frontier`. |
| `CATALOG_NO_MATCH` | No ready catalog profile matches capabilities/cost, unknown profileId, adapter unavailable/unauthenticated. | Run `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `discover`, fix `match`/profile, or report the gap to the user. |
| `MODEL_REQUIRED` / `MODEL_NOT_FOUND` / `MODEL_NOT_CATALOGED` | Spawn or catalog route lacks a valid/known model. | Verify the profile with `agent_catalog({ action: "get", ... })`; use a catalog profile or explicit allowed model; report instead of guessing. |
| `PARTICIPANT_NOT_FOUND` | Spawned participant id/name typo, cancelled/removed participant, or `parent` target from root. | Refresh `agent_status({ rootId: "{{root_id}}" })` and use a live id/name; fix the roster/state key. |
| `MESSAGE_NOT_FOUND` | Replying to an unknown/expired question/escalation id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status` and reply to a pending message id; do not invent ids. |
| `VERSION_CONFLICT` | State CAS `expectedVersion` did not match current version. | Re-read via `agent_state({ action: "get", key, rootId: "{{root_id}}" })`; update `expectedVersion` only if safe. For claims/unique keys, do not overwrite another writer. |
| `TARGET_IN_OTHER_RUN` | Attaching/controlling a participant or session already bound to a different run/root. | Stop; report which target conflicts. Do not detach/steal another run's participant; choose a fresh session/name or attach flow. |
| `WORKTREE_UNAVAILABLE` | Participant has no isolated worktree, workspace port not configured, non-git cwd/empty repo, or git failure/timeout. | Check `workspaceMode` and repository readiness; use `"shared"` for non-git work or report the environment gap. Do not invent workspace leases. |
| `WORKTREE_CONFLICT` | `agent_integrate` merge/patch/cherry-pick conflict (including dry run). | Stop integration immediately. Preserve worktree if needed (`keepConflict`/`keepWorktree` policy), request revision from the worker with conflict details, or discard/fail and report. Never force a merge. |
| `timed_out` | Bounded `agent_wait`, `agent_ask`, or `agent_inbox({ wait: true })` expired without settlement/answer. | Treat wait as expired, not failed work. Check `agent_status`/`agent_inbox`; handle pending asks; then end turn (expect wakeup) or make one new bounded wait per retry policy. Never tight-loop or `sleep`. |
| `PLUGINS_UNAVAILABLE` | Host bridge has no plugin dispatch (e.g. daemon-only host) or plugin tool unavailable. | Report that plugin tools are unavailable in this host; do not bypass the host. |

## Guardrail and approval failures

- Guardrail payloads may include `requiredTool` and `skillUri`; make that tool
  call next and reload the named skill before continuing.
- Never try an alternate tool to dodge a rejected transition (for example
  writing state directly when `agent_run`/`agent_spawn` was rejected).
- If a worker returns `blocked` with an external dependency, surface the blocker
  in `{{state_prefix}}:result` and close/report; do not mark the run completed.

## CLI fallback exit codes

When using the compact CLI fallback from the tool surface paragraph: `0` = ok;
`2` = invalid/missing state, catalog/model, or not found; `3` = timeout;
`4` = unauthorized/lease/cap/cost; `5` = worktree conflict, CAS
`VERSION_CONFLICT`, or `TARGET_IN_OTHER_RUN`. Map these to the same actions as
the code table above.
