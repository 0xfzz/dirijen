# Council — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-council/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool` first. Reload the named
skill via `skill_load({ "name": "dirijen-recipe-council" })` or
`agent_guide({ "recipe": "council" })` when `skillUri` is present or guidance
is missing. Guardrails are corrective only and never grant authority: catalog
readiness, model binding, cost ceilings, caps/depth, scopes, CAS versions,
worktrees, and deadlines remain enforced server-side.

## Error table

| Code | Typical council cause | Action |
|---|---|---|
| `UNAUTHORISED` | Peer attempted privileged action, answered its own escalation, addressed outside root, or `delegatedAllowed: false` escalation handled without authority. | Stop; route to chair/human. Never retry with another identity or spoof a role. |
| `LEASE_REVOKED` | Peer/session lease revoked or expired after host restart/cancel. | Stop using that peer; inspect `agent_status`; report/recover through chair action only if allowed. |
| `INVALID_STATE` | Out-of-order round, missing/duplicate participant state, bad message kind/option, invalid topic/round argument, guardrail phase mismatch. | Read `nextStep`/`requiredTool`; fix phase/argument (e.g. snapshot the prior round before prompting the next) and call the required tool. Do not retry unchanged. |
| `CAP_EXCEEDED` | `maxParticipants`, `maxConcurrent`, or `maxMessagesPerRoot` reached (too many peers/rounds/channel posts). | Reduce peer count/rounds or channel chatter; reuse existing peers; never spawn around the cap. |
| `PARTICIPANT_NOT_FOUND` | Prompting/cancelling an unknown or already-removed peer id/name. | Refresh `agent_status({ rootId: "{{root_id}}" })` and roster state; use a live id/name. |
| `MESSAGE_NOT_FOUND` | Replying to a stale/unknown ask id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status` and reply to a pending message id. |
| `VERSION_CONFLICT` | State CAS version mismatch when writing round/roster/verdict keys. | Re-read key with `agent_state({ action: "get", ... })`; retry with current `expectedVersion` only when semantically safe. |
| `TARGET_IN_OTHER_RUN` | Attaching/steering a peer/session bound to another run. | Do not steal it; report and use a fresh peer/session. |
| `WORKTREE_UNAVAILABLE` | Council spawned a peer in isolated/readonly mode without a usable git worktree/workspace port. | Use `workspaceMode: "shared"` for debate-only councils or report the workspace gap. Do not invent leases. |
| `WORKTREE_CONFLICT` | Council worktree integration conflicted (only if a council was asked to produce code and integrate). | Stop; do not force merge. Request revision or discard and report. |
| `COST_TIER_EXCEEDED` / `CATALOG_NO_MATCH` / `MODEL_*` | No distinct ready profile within cost tier, unknown profile, unauthenticated adapter. | Run `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `recommend` with adjusted `excludeProfiles`/capabilities; report gaps rather than substituting frontier silently. |
| `MAX_DEPTH_EXCEEDED` | Nested peer spawning exceeded depth. | Keep council peers flat; report. |
| `timed_out` | Bounded wait/ask/inbox expired before peer contributions/answer. | Treat as expired, not failed work; check `agent_status`/`agent_inbox`, answer pending asks, advance cursor, then end turn or make one new bounded wait. Never tight-loop or `sleep`. |

## Guardrail and approval failures

- Follow `nextStep`/`requiredTool` exactly (for example record the missing
  round snapshot before prompting the next round or synthesizing).
- If a peer asks a question or requests permission, answer via `agent_reply`
  first; permission escalations with `delegatedAllowed: false` require
  coordinator/human authority.
- If a guardrail says reload `skillUri`, call
  `skill_load({ "name": "dirijen-recipe-council" })` before continuing.

## CLI fallback exit codes

With the compact CLI fallback surface: `0` ok; `2` invalid state/catalog/model
or not found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree
conflict/CAS `VERSION_CONFLICT`/`TARGET_IN_OTHER_RUN`. Apply the same actions
as above.
