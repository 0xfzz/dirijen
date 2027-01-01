---
"@dirijen/coordination": patch
"@dirijen/runtime": patch
"@dirijen/web": patch
"@dirijen/web-sdk": patch
---

Follow-up fixes to agent coordination:

- The chat that opens a run is now woken for that run's results and questions.
- An agent lists and reads only runs its chat is in, started or opened.
- A result is held while the chat is mid-turn, so one already read with `agent_wait` is not delivered again.
- A message another agent sent shows who sent it instead of a raw `agent:p_…` prefix.
- Spawned agents get a short `dirijen-participant` skill instead of the full coordinator guide, and a mention spawn now passes its brief in one call.
- Closing a run settles the coordinator record nobody sits in, and errors give a next step that fits their cause.
