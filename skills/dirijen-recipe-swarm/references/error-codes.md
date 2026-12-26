# Swarm — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-swarm/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool` first. Reload the named
skill via `skill_load({ "name": "dirijen-recipe-swarm" })` or
`agent_guide({ "recipe": "swarm" })` when `skillUri` is present or guidance is
missing. Guardrails validate phases/arguments and never grant authority:
catalog readiness, model binding, cost ceilings, caps/depth, scopes, CAS
versions, worktree leases, and deadlines remain enforced server-side.

## Error table

| Code | Typical swarm cause | Action |
|---|---|---|
| `UNAUTHORISED` | Worker tried to spawn/create run/integrate, answer its own escalation, address outside root, or handle a `delegatedAllowed: false` escalation without authority. | Stop; report to coordinator/human. Never retry with another identity or forge role. |
| `LEASE_REVOKED` | Worker/coordinator lease revoked or expired after cancel/host restart. | Stop using that lease; inspect status; report/recover only through allowed coordinator action. |
| `INVALID_STATE` | Guardrail phase mismatch (e.g. claims before tasks), malformed key/value, bad task state, invalid message option, missing worker brief fields. | Read `nextStep`/`requiredTool` and perform it; fix arguments/phase and retry once. Do not retry unchanged. |
| `CAP_EXCEEDED` | Participant/turn/message caps reached (too many workers/tasks/messages or oversized board). | Reduce worker pool/task chatter or report; never spawn around caps. |
| `MAX_DEPTH_EXCEEDED` | Nested spawning exceeded depth. | Keep workers flat under coordinator; report. |
| `COST_TIER_EXCEEDED` / `CATALOG_NO_MATCH` / `MODEL_REQUIRED` / `MODEL_NOT_FOUND` / `MODEL_NOT_CATALOGED` | No ready profile matches capabilities/cost, unknown profile/model, adapter unavailable. | Refresh `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `discover`/`recommend`; adjust within budget or report. Never silently switch to frontier/uncataloged model. |
| `PARTICIPANT_NOT_FOUND` | Unknown/cancelled worker id/name in send/cancel/diff/status. | Refresh `agent_status({ rootId: "{{root_id}}" })` and roster; use live ids/names. |
| `MESSAGE_NOT_FOUND` | Replying to an unknown/expired ask id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status`; reply to pending ids only. |
| `VERSION_CONFLICT` | CAS claim (`expectedVersion: 0`) lost to another worker, or state update used stale `expectedVersion`. | **For claims: normal race — do not retry same task; move to another unclaimed task.** For coordinator-owned updates: re-read key and retry with current version only when safe; never overwrite another owner's claim. |
| `TARGET_IN_OTHER_RUN` | Attaching/controlling a session/participant bound to another run. | Stop; report; use fresh session/participant or reconcile from live status. |
| `WORKTREE_UNAVAILABLE` | Isolated worker without usable git worktree/workspace port, non-git cwd, git failure. | Use `workspaceMode: "shared"` when worktrees are not required, or report environment gap. Do not invent leases. |
| `WORKTREE_CONFLICT` | Integrating isolated worker worktrees conflicted (if used). | Stop integration; do not force merge. Request revision/discard/fail and report. |
| `timed_out` | Bounded wait/ask/inbox/channel wait expired before settlement/answer. | Treat wait as expired, not failure; inspect status/inbox, answer pending asks, advance cursor, then end turn or one new bounded wait per policy. Never tight-loop or `sleep`. |

## Guardrail and approval failures

- Follow `nextStep`/`requiredTool` exactly (for example seed tasks before
  spawning, or record result before closing/reconciling).
- Answer every pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })` before ending a
  turn. Permissions with `delegatedAllowed: false` require coordinator/human
  authority; a participant cannot answer its own escalation.
- If `skillUri` is provided, reload
  `skill_load({ "name": "dirijen-recipe-swarm" })` before continuing.

## CLI fallback exit codes

For the compact CLI fallback surface: `0` ok; `2` invalid state/catalog/model
or not found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree
conflict/CAS `VERSION_CONFLICT`/`TARGET_IN_OTHER_RUN`. Note that for swarm claim
CAS, exit 5 on a create-only claim means you lost the race — choose the next
task rather than retrying the same claim unchanged.
