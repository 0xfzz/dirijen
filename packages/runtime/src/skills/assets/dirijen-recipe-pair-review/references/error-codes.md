# Pair Review — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-pair-review/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool` first. Reload the named
skill via `skill_load({ "name": "dirijen-recipe-pair-review" })` or
`agent_guide({ "recipe": "pair-review" })` when `skillUri` is present or
guidance is missing. Guardrails validate phases/arguments and never grant
authority: catalog readiness, model binding, cost ceilings, caps/depth, scopes,
CAS versions, worktree leases, and deadlines remain enforced server-side.

## Error table

| Code | Typical pair-review cause | Action |
|---|---|---|
| `UNAUTHORISED` | Participant tried to spawn/integrate/close run, reviewer tried to start a run/steer, or an escalation with `delegatedAllowed: false` was answered without authority. | Stop; route to coordinator/human. Never retry with another identity or forge role. |
| `LEASE_REVOKED` | Coder/reviewer lease revoked or expired after cancel/host restart. | Stop using that participant; inspect status; report/recover only via coordinator action if allowed. |
| `INVALID_STATE` | Missing/malformed verdict, revision/integration attempted before coder/reviewer terminal, bad workspace mode/strategy/participant state transition, guardrail phase mismatch. | Read `nextStep`/`requiredTool`; fix missing verdict/state/argument and call required tool. Do not retry unchanged. |
| `CAP_EXCEEDED` | Participant/turn/message caps reached (too many rounds/participants/messages). | Reduce rounds/participants or stop; never spawn around caps. |
| `MAX_DEPTH_EXCEEDED` | Nested spawning exceeded depth. | Keep coder/reviewer flat under the coordinator; report. |
| `COST_TIER_EXCEEDED` / `CATALOG_NO_MATCH` / `MODEL_REQUIRED` / `MODEL_NOT_FOUND` / `MODEL_NOT_CATALOGED` | No distinct implement/code-review profile within cost, unknown profile, unauthenticated adapter. | Refresh `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `recommend` (check `excludeProfiles`); adjust within budget or report. Never silently switch to frontier or the coder's profile as reviewer. |
| `PARTICIPANT_NOT_FOUND` | Typo/stale coder or reviewer id/name in diff/integrate/send/inbox. | Refresh `agent_status({ rootId: "{{root_id}}" })` and roster; use live participant ids/names. |
| `MESSAGE_NOT_FOUND` | Replying to an unknown/expired ask id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status`; reply to pending message ids only. |
| `VERSION_CONFLICT` | CAS write to verdict/roster/result state used stale `expectedVersion`. | Re-read key via `agent_state({ action: "get", ... })`; retry with current version only when safe. Do not overwrite a reviewer's verdict with a different decision. |
| `TARGET_IN_OTHER_RUN` | Attaching/controlling a session/participant bound to another run. | Stop; report; use a fresh session/participant or reconcile from live status. |
| `WORKTREE_UNAVAILABLE` | Coder spawned without isolated worktree/workspace port, non-git cwd/empty repo, uncleared git failure, or reviewer has no readonly stacked worktree/inspection grant. | Check `workspaceMode`, git readiness, `fromParticipantId`/`inspectParticipantIds`, and workspace port; fix on a new spawn or report environment gap. Do not invent leases. |
| `WORKTREE_CONFLICT` | `agent_integrate` merge/patch/cherry-pick conflicted in dry-run or real integration. | Stop integration; do not force merge. Request revision from coder with conflict notes, discard rejected worktree, or fail/cleanup/report. |
| `timed_out` | Bounded wait/ask/inbox expired before coder/reviewer settlement or answer. | Treat wait as expired, not failure; inspect status/inbox, answer pending asks, advance cursor, then end turn or make one new bounded wait per retry policy. Never shell `sleep` or tight-loop. |

## Guardrail and approval failures

- Follow `nextStep`/`requiredTool` exactly (for example ensure
  `{{state_prefix}}:verdict:round:1` exists before revision or integration).
- Answer every pending question/escalation (permissions included) with
  `agent_reply({ messageId, option? | answer?, detail? })`. A participant
  cannot answer its own escalation; `delegatedAllowed: false` requires
  coordinator/human authority.
- If `skillUri` is provided, reload
  `skill_load({ "name": "dirijen-recipe-pair-review" })` before continuing.

## CLI fallback exit codes

For the compact CLI fallback surface: `0` ok; `2` invalid state/catalog/model
or not found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree
conflict/CAS `VERSION_CONFLICT`/`TARGET_IN_OTHER_RUN`. Apply the actions above.
