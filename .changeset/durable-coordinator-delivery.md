---
"@dirijen/coordination": minor
"@dirijen/web-sdk": minor
"@dirijen/web": minor
---

Make the coordinator and agent-to-agent mail durable. A run now outlives its chat: deleting the coordinator's session detaches the seat, children keep working, and a person can adopt the run into a new session. Messages that wake an agent carry a persisted delivery state with retry and boot replay, answers wake their askers, and askers with an open question release their concurrency slot. A coordinator turn error no longer cancels healthy children, cut-off and refused turns settle as failed with their partial output, and long reports keep their end. Adds the typed `CoordinationPort` (in process and over the broker, with a version handshake and a state-based `join`), the `beforeDispatch`/`beforeWake`/`beforeSettle` rewrite hooks, and a `coordination:drive` plugin capability. Sending mail to an address with no participant is now rejected.
