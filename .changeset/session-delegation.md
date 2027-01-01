---
"@dirijen/coordination": minor
"@dirijen/web-sdk": minor
"@dirijen/web": minor
"@dirijen/cli": minor
---

Delegate a task to a chat that already exists. Drag a chat onto the composer and choose Delegate or Recall, or use the `+` menu or the chat's row menu. This chat's agent does its own part first (thinking, asking you questions), then hands the other chat a task it writes, with the `agent_delegate` tool or `dirijen agent delegate`. A card shows progress and the result, which is added to your next message. Spawned chats now hang under their parent with tree lines.

Plugins get the `composer.sessionDropAction` extension point, the `composer.dropZones`, `composer.sessionChoices` and `transcript.delegationCard` surfaces, the `delegation.created` and `delegation.settled` hooks, and `clientState.coordination.delegations(sessionId)`.

Behaviour changes: a delegate chip asks this chat's agent to hand over a task instead of attaching the other chat, needs a harness with MCP support, and can name a chat in another run.
