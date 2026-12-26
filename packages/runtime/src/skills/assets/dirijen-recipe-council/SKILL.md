---
name: dirijen-recipe-council
description: "Use when convening multiple distinct peers for structured multi-round debate, critique, or option analysis on a shared channel and synthesizing a justified decision with recorded consensus and dissent."
---

# Dirijen Recipe — Council

Run a chaired multi-round council: select distinct catalog profiles, spawn peer
participants with `explicit_only` settling, direct rounds on a shared channel,
snapshot each round in run state, synthesize a verdict, clean up peers, and
close the run.

## Live context

- Recipe: `{{recipe_id}}` (version `{{recipe_version}}`)
- Run: `{{run_id}}` · Root: `{{root_id}}`
- Role: `{{role}}` · Participant: `{{participant_name}}` · Session: `{{session_id}}`
- Workspace: `{{workspace_mode}}` at `{{worktree_path}}` · Working dir: `{{cwd}}`
- State prefix: `{{state_prefix}}` · Shared channel: `{{channel}}`

If a live value is empty or `none`, use the ids/channel returned or created in
the step; keep one channel/thread id consistent for the whole council.

## Tool surface

{{tool_surface}}

## Execution checklist

- [ ] Run/root, topic, threadId, channel, recipe version persisted in meta.
- [ ] Distinct profiles selected with `excludeProfiles`; peers spawned with `autoSettle: "explicit_only"` and channel/thread brief.
- [ ] Roster persisted; cursor captured before prompting each round.
- [ ] Round prompts sent with `onBusy: "queue"`; every pending ask/permission answered.
- [ ] Waits bounded and ask-aware; cursor advanced; round completion verified via `agent_status`.
- [ ] Each round snapshotted in `{{state_prefix}}:round:<r>` with peer turn counts before the next round.
- [ ] Channel transcript and snapshots read before synthesis; verdict records consensus, dissent, rationale, and references.
- [ ] Peers cancelled/settled; verdict/result persisted; run closed on every path; user report accurate.

## Guardrails and authority

Recipe-aware server guardrails validate phases/arguments and persist recipe
id/version/digest in run metadata and `{{state_prefix}}:meta`. Malformed
transitions return an MCP `isError: true` result with JSON:

```json
{
  "code": "INVALID_STATE",
  "message": "round 2 cannot start before round 1 is recorded",
  "nextStep": "Snapshot round 1 under {{state_prefix}}:round:1, then prompt peers for round 2.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-council/SKILL.md"
}
```

Parse the payload and follow `nextStep`/`requiredTool`; reload `skillUri` with
`skill_load({ "name": "dirijen-recipe-council" })` or
`agent_guide({ "recipe": "council" })` when needed. Never bypass guardrails
with another tool, retry unchanged arguments, or invent alternate state keys.
Guardrails are corrective only and never grant authority: catalog/model/cost
checks, caps, scopes, CAS versions, worktrees, and deadlines remain enforced
server-side.

## Role routing

- **Coordinator / chair**: follow the ordered procedure below. You create the
  run, pick distinct profiles, spawn peers, direct rounds, record round
  snapshots, synthesize, cancel/settle peers, and close the run.
- **Peer**: follow your brief and `references/peer-protocol.md`. Read the
  channel, post your round positions/critiques, stay available for follow-up
  rounds, ask the chair when blocked, and report only when instructed or done.

## Coordinator procedure

### 1. Confirm or create the run

```js
agent_run({ action: "get", id: "{{run_id}}" })

agent_run({
  action: "create",
  cwd: "{{cwd}}",
  kind: "council",
  title: "<topic>",
  deadlineAt: 1790000000000,
  meta: {
    recipe: "{{recipe_id}}",
    recipeVersion: "{{recipe_version}}",
    skillDigest: "<digest from skill metadata if available>"
  }
})
```

Use the returned `id` as the run/root id. Choose a thread id (for example
`council_<runIdBase36>`) and a unique channel name (live value `{{channel}}`,
e.g. `council-<threadId>`). Initialize state:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:meta",
  rootId: "{{root_id}}",
  value: {
    recipe: "{{recipe_id}}",
    version: "{{recipe_version}}",
    phase: "setup",
    topic: "<topic>",
    threadId: "<threadId>",
    channel: "{{channel}}",
    rounds: 2,
    startedAt: "<ISO date>",
    deadlineAt: 1790000000000
  }
})
```

### 2. Select distinct profiles and spawn peers

Use `agent_catalog({ action: "recommend", ... })` with `excludeProfiles` so
peers have distinct profiles (capabilities may repeat across profiles; avoid
duplicating the same profile):

```js
agent_catalog({
  action: "recommend",
  capabilities: ["design", "architecture"],
  maxCostTier: "standard",
  excludeProfiles: ["<alreadyChosenProfileIds>"],
  cwd: "{{cwd}}"
})
```

Default to 2 rounds and a small peer count (2–4) within caps. Spawn each peer
with `autoSettle: "explicit_only"` so peers remain available between rounds,
and include the channel/thread/protocol in the brief:

```js
agent_spawn({
  profileId: "<profileIdFromRecommend>",
  role: "council-peer-1",
  name: "peer-1",
  cwd: "{{cwd}}",
  rootId: "{{root_id}}",
  workspaceMode: "shared",
  maxCostTier: "standard",
  autoSettle: "explicit_only",
  idempotencyKey: "council:{{run_id}}:peer:1",
  meta: { recipe: "council", peerIndex: 1, threadId: "<threadId>" },
  brief: [
    "Council topic: <topic>",
    "Shared channel: {{channel}} (name without channel: prefix); thread: <threadId>",
    "Read peers before posting: agent_channel({ action: \"read\", channel: \"{{channel}}\", threadId: \"<threadId>\" })",
    "Post positions/critiques: agent_channel({ action: \"post\", channel: \"{{channel}}\", threadId: \"<threadId>\", body: \"...\" })",
    "Stay in the council; wait for round instructions and end your turn after posting. Ask the chair with agent_ask if blocked. Do not create runs or integrate." 
  ].join("\n")
})
```

Record the roster:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:roster",
  rootId: "{{root_id}}",
  value: {
    "peer-1": { participantId: "<id1>", name: "peer-1", role: "council-peer-1", profileId: "<profileId>" },
    "peer-2": { participantId: "<id2>", name: "peer-2", role: "council-peer-2", profileId: "<profileId>" }
  }
})
```

### 3. Run rounds (r = 1 .. rounds)

For each round:

1. Capture the journal cursor **before** prompting peers:

   ```js
   agent_status({ rootId: "{{root_id}}" })   // use returned headSeq as afterSeq
   ```

2. Prompt every non-terminal peer for the round with `onBusy: "queue"`:

   ```js
   agent_send({
     to: "<peerNameOrId>",
     kind: "instruction",
     onBusy: "queue",
     body: "Round 1/2. Read prior posts via agent_channel read {{channel}} (thread <threadId>), then post your Round 1 analysis/critique to {{channel}}. Topic: <topic>. Peers: peer-1 (<id1>), peer-2 (<id2>)."
   })
   ```

3. End your turn and expect wakeups, or perform a bounded, ask-aware wait until
   each peer has contributed the round's turn (or settled):

   ```js
   agent_wait({
     afterSeq: 42,
     rootId: "{{root_id}}",
     types: ["participant.turn.completed", "participant.settled", "message.question", "attention.escalated"],
     subjectIds: ["<id1>", "<id2>"],
     mode: "any",
     timeoutMs: 60000
   })
   ```

   - Always handle `message.question`/`attention.escalated` immediately:
     inspect `agent_inbox({ status: ["pending"], markDelivered: true })` and
     `agent_reply({ messageId, option? | answer?, detail? })`. A
     `delegatedAllowed: false` escalation needs coordinator/human authority.
   - Check progress with `agent_status({ rootId: "{{root_id}}" })`: round
     completes when every peer is `waiting` with the expected `turnCount` for
     this round (or terminal per policy), or a peer is terminal. If a peer
     `failed`/`cancelled`, abort the round as failed (see recovery reference).
   - On `timed_out`, check status/deadline and follow
     `references/retry-and-deadlines.md`; do not tight-loop or shell `sleep`.
   - Advance `afterSeq` to returned `headSeq` on every wait.

4. Snapshot the round tally from channel traffic and peer status:

   ```js
   agent_channel({ action: "read", channel: "{{channel}}", threadId: "<threadId>", limit: 200 })
   agent_state({
     action: "put",
     key: "{{state_prefix}}:round:1",
     rootId: "{{root_id}}",
     value: {
       round: 1,
       messageCount: 2,
       peers: [{ id: "<id1>", name: "peer-1", turnCount: 1 }, { id: "<id2>", name: "peer-2", turnCount: 1 }],
       summary: "<concise tally of positions/critiques>"
     }
   })
   agent_event_emit({
     type: "recipe.council.round.completed",
     rootId: "{{root_id}}",
     data: { round: 1, messageCount: 2 }
   })
   ```

5. Repeat for the configured rounds. Do not start round `r+1` until round `r`
   is snapshotted (guardrails may enforce this with a corrective `isError`).

### 4. Synthesize the verdict

Read the full channel transcript and round snapshots before deciding:

```js
agent_channel({ action: "read", channel: "{{channel}}", threadId: "<threadId>", limit: 200 })
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:round:" })
```

Write the synthesis to state. Be faithful to the transcript: record consensus,
disagreements/minority positions, rationale, and references to posts/peers; do
not invent agreement or citations:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:verdict",
  rootId: "{{root_id}}",
  value: {
    topic: "<topic>",
    consensus: ["<agreed point>"],
    disagreements: [{ point: "<issue>", positions: ["<peer-1 position>", "<peer-2 position>"] }],
    recommendation: "<final recommendation>",
    rationale: "<why, grounded in channel posts>",
    references: [{ peerId: "<id>", name: "peer-1", peerName: "peer-1" }]
  }
})
agent_event_emit({
  type: "recipe.council.synthesized",
  rootId: "{{root_id}}",
  data: { rounds: 2, recommendation: "<short recommendation>" }
})
```

See `references/synthesis.md` for the synthesis checklist and contract.

### 5. Settle peers and close the run

With `autoSettle: "explicit_only"`, peers stay available between rounds. When
the council is complete, cancel/settle remaining peers (no need to keep them
for follow-ups unless requested):

```js
agent_cancel({ participantId: "<id1>", reason: "council_finished", cascade: false })
agent_cancel({ participantId: "<id2>", reason: "council_finished", cascade: false })

agent_run({ action: "update", id: "{{run_id}}", meta: { phase: "closed", outcome: "completed" } })
agent_run({ action: "close", id: "{{run_id}}", state: "completed" })
```

On failure/abort, cancel remaining peers with `reason: "council_aborted"`,
persist a partial/failure verdict or result note, close the run `failed` (or
`cancelled` for user abort), and report clearly. Close the run on **every**
exit path.

Report the verdict to the user: recommendation, key consensus/dissent,
rounds run, peers, and state keys.

## State and event conventions

| Key / event | Value contract |
|---|---|
| `{{state_prefix}}:meta` | `{ recipe, version, phase: "setup" \| "spawning" \| "rounds" \| "synthesis" \| "closed", topic, threadId, channel, rounds, startedAt, deadlineAt? }` |
| `{{state_prefix}}:roster` | `{ [peerName]: { participantId, name, role, profileId } }` |
| `{{state_prefix}}:round:<r>` | `{ round, messageCount, peers: [{ id, name, turnCount }], summary }` |
| `{{state_prefix}}:verdict` | `{ topic, consensus: string[], disagreements: [{ point, positions }], recommendation, rationale, references: [{ peerId, name, peerName? }] }` |
| `recipe.council.round.completed` / `.synthesized` | Emitted with `agent_event_emit({ type, rootId: "{{root_id}}", data })`; only registered `recipe.*` namespace event types are accepted. |

## References at action gates

- Before retrying any failed call or handling an `isError` payload: load
  `references/error-codes.md`.
- Before extending waits/deadlines or choosing retry behavior: load
  `references/retry-and-deadlines.md`.
- When an ask interrupts a wait, a peer fails/stalls, or abort/recovery is
  needed: load `references/recovery.md`.
- When writing peer briefs or debugging peer behavior: load
  `references/peer-protocol.md`.
- Before writing the final verdict/user answer: load `references/synthesis.md`.
