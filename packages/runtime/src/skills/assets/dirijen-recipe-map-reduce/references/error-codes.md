# Map-Reduce — Error Codes and Recovery Payloads

Every MCP tool failure returns `isError: true` with a JSON text payload:

```json
{
  "code": "INVALID_STATE",
  "message": "human-readable cause",
  "nextStep": "optional corrective instruction",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-map-reduce/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool` first. Reload the named
skill via `skill_load({ "name": "dirijen-recipe-map-reduce" })` or
`agent_guide({ "recipe": "map-reduce" })` when `skillUri` is present or
guidance is missing. Guardrails validate phases/arguments and never grant
authority: catalog readiness, model binding, cost ceilings, caps/depth, scopes,
CAS versions, worktree leases, and deadlines remain enforced server-side.

## Error table

| Code | Typical map-reduce cause | Action |
|---|---|---|
| `UNAUTHORISED` | Non-coordinator tried to spawn/create run/integrate; participant answered own escalation or addressed out-of-root; `delegatedAllowed: false` escalation handled without authority. | Stop; report to coordinator/user. Never retry with another identity or forge role. |
| `LEASE_REVOKED` | Mapper/reducer/coordinator lease revoked or expired after cancel/host restart. | Stop using that lease; inspect status; recover only through allowed coordinator action. |
| `INVALID_STATE` | Reducer spawned before mapper ids/roster recorded, missing shard manifest, invalid `dependsOn`/`onDepFailure`, malformed state/option, guardrail phase mismatch. | Read `nextStep`/`requiredTool`; fix phase/arguments and call required tool. Do not retry unchanged. |
| `CAP_EXCEEDED` | Too many shard mappers/participants, concurrent cap, turns, or messages reached. | Reduce shard count/parallelism or run shards in bounded waves; stop/report if unavoidable. Never spawn around caps. |
| `MAX_DEPTH_EXCEEDED` | Nested spawning past `maxDepth`. | Keep mappers/reducer flat under coordinator; report. |
| `COST_TIER_EXCEEDED` / `CATALOG_NO_MATCH` / `MODEL_REQUIRED` / `MODEL_NOT_FOUND` / `MODEL_NOT_CATALOGED` | No ready profile matches mapper/reducer capabilities/cost, unknown profile/model, adapter unavailable/unauthenticated. | Refresh `agent_catalog({ action: "list", onlyReady: true, cwd: "{{cwd}}" })` / `discover`/`recommend`; adjust within budget or report. Never silently switch to frontier or uncataloged model. |
| `PARTICIPANT_NOT_FOUND` | Unknown/cancelled mapper/reducer id/name in wait/diff/cancel/status. | Refresh `agent_status({ rootId: "{{root_id}}" })` and roster; use live ids/names. |
| `MESSAGE_NOT_FOUND` | Replying to unknown/expired ask id. | Refresh `agent_inbox({ status: ["pending"] })` / `agent_status`; reply to pending ids only. |
| `VERSION_CONFLICT` | CAS update to manifest/roster/result/state key used stale `expectedVersion`. | Re-read key with `agent_state({ action: "get", ... })`; retry with current version only when safe. Do not overwrite another writer's shard output. |
| `TARGET_IN_OTHER_RUN` | Attaching/controlling a session/participant already bound to another run. | Stop; report; use fresh session/participant or reconcile from live status. |
| `WORKTREE_UNAVAILABLE` | Isolated mapper/reducer without usable git worktree/workspace port, non-git cwd, git failure/timeout. | Use `workspaceMode: "shared"` for read-only/analysis shards or report environment gap; do not invent leases. |
| `WORKTREE_CONFLICT` | Integrating isolated mapper/reducer worktrees conflicted. | Stop integration; do not force merge. Request revision/discard/fail and report. |
| `timed_out` | Bounded wait/ask/inbox expired before mapper/reducer settlement or answer. | Treat wait as expired, not failure; inspect status/inbox, answer pending asks, advance cursor, then end turn or one new bounded wait per policy. Never tight-loop or `sleep`. |

## Guardrail and dependency failures

- Follow `nextStep`/`requiredTool` exactly (e.g. record mapper roster/ids
  before spawning reducer; write manifest before mapper spawn).
- Reducer `dependsOn` + `onDepFailure: "fail"` means foreground dependency
  failure prevents normal reduction; coordinator must still inspect, clean up
  active participants, close run failed/cancelled, and report.
- Answer every pending question/escalation by message id with
  `agent_reply({ messageId, option? | answer?, detail? })` before ending a turn.
  `delegatedAllowed: false` requires coordinator/human authority; participants
  cannot answer their own escalations.
- If `skillUri` is provided, reload
  `skill_load({ "name": "dirijen-recipe-map-reduce" })` before continuing.

## CLI fallback exit codes

For the compact CLI fallback surface: `0` ok; `2` invalid state/catalog/model
or not found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree
conflict/CAS `VERSION_CONFLICT`/`TARGET_IN_OTHER_RUN`. Apply the actions above.
