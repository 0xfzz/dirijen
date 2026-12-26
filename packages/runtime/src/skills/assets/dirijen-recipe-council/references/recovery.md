# Council — Recovery Guide

## First response to any failure

1. Parse the MCP `isError` payload (`code`, `message`, `nextStep`,
   `requiredTool`, `skillUri`).
2. Follow `nextStep`/`requiredTool`; reload `skillUri` with
   `skill_load({ "name": "dirijen-recipe-council" })` or
   `agent_guide({ "recipe": "council" })`.
3. Refresh live state before changing course:

   ```js
   agent_status({ rootId: "{{root_id}}" })
   agent_inbox({ status: ["pending"], markDelivered: true })
   agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:" })
   agent_channel({ action: "read", channel: "{{channel}}", threadId: "<threadId>", limit: 200 })
   ```

4. Do not bypass authority/cost/caps/guardrails or invent peer output.

## Scenario: ask or permission escalation

- A peer asks during a round via `agent_ask`; `agent_wait` returns
  `message.question`/`attention.escalated` or the host wakes the chair.
- Read the pending message/options via `agent_inbox`/`agent_status`, then:

  ```js
  agent_reply({ messageId: "<messageId>", option: "<optionId>" })
  agent_reply({ messageId: "<messageId>", answer: "<answer>", detail: "<context>" })
  ```

- If options exist, use a valid option id; server rejects invalid options with
  `INVALID_STATE`. For escalations with `delegatedAllowed: false`, route to
  human/coordinator authority; never fake approval.
- A participant cannot answer its own escalation (`UNAUTHORISED`).

## Scenario: `timed_out`

- The bounded wait/ask expired; peers may still be working or may have missed
  the instruction.
- Inspect `agent_status` (peer states, `turnCount`, reports) and inbox; answer
  any pending asks.
- If peers are still running, end your turn (expect wakeup) or perform one new
  bounded wait after checking the run deadline.
- If a peer is `waiting` with too few turns, re-send a concise round reminder
  with `agent_send({ to, kind: "instruction", onBusy: "queue" })` once, then
  wait again. Do not spam prompts or spin on waits.

## Scenario: peer fails or is cancelled mid-round

- `agent_status` shows `failed`/`cancelled`; report/error fields explain why.
- Option A (policy allows, caps/cost permit): spawn a replacement peer with a
  new idempotency key, update `{{state_prefix}}:roster`, and keep the same
  channel/thread, informing the replacement of the topic/round and any prior
  posts it must read.
- Option B: abort the council — cancel remaining peers with reason
  `council_aborted`, record failure/partial verdict state, close run `failed`,
  report. Do not silently ignore a dead peer and claim full peer participation.
- If a peer is `blocked` on an external dependency, answer its ask or treat the
  round as blocked and report.

## Scenario: channel empty or missing peer posts

- Verify the brief included the exact channel name (`{{channel}}`, no
  `channel:` prefix mismatch) and thread id.
- Read with both limit/afterSeq and check `agent_channel({ action: "read",
  channel: "{{channel}}", threadId: "<threadId>", limit: 200 })`.
- If a peer completed its turn without posting, send a corrective instruction
  to post its position on the channel now; wait boundedly. If it still does
  not, record the missing contribution and fail/abort rather than fabricating
  consensus.

## Scenario: guardrail rejects round ordering or phase

- Example: prompting round 2 before `{{state_prefix}}:round:1` exists, or
  synthesizing before rounds finish.
- Follow `nextStep`/`requiredTool`: write the missing round snapshot
  (`agent_state`), update meta phase if required, then retry the intended call
  once.
- Do not create alternate state keys or skip a round to satisfy the call.
- Reload the skill if `skillUri` is present.

## Scenario: catalog/profile selection problems

- `CATALOG_NO_MATCH` with `excludeProfiles` means no distinct ready profile
  remains: reduce peer count, expand capabilities, try a higher allowed cost
  tier only if authorized, or run `agent_catalog({ action: "discover" })` and
  report gaps.
- `COST_TIER_EXCEEDED`: lower `maxCostTier`/choose allowed profile or report.
- Never select `frontier` unless explicitly required and authorized.

## Scenario: context loss / compaction / stale roster

- Reload guidance: `skill_load({ "name": "dirijen-recipe-council" })` and
  `skill_load({ "name": "dirijen-agent" })`.
- Re-read `agent_run({ action: "get", id: "{{run_id}}" })`,
  `agent_state({ action: "get", key: "{{state_prefix}}:meta" })`, roster, round
  snapshots, and channel transcript to reconstruct which round/peers are live.
- Use live `agent_status` ids rather than trusting stale local notes.

## Scenario: abort or user cancellation

1. Stop prompting rounds.
2. Cancel active peers:
   `agent_cancel({ participantId: "<id>", reason: "council_aborted", cascade: false })`.
3. Record partial outcome (rounds completed, pending questions, missing
   verdict) under state; do not fabricate a verdict.
4. Close run: `agent_run({ action: "close", id: "{{run_id}}", state: "failed" | "cancelled" })`.
5. Report to the user what was completed and what was cancelled.
