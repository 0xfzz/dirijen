---
"@dirijen/coordination": patch
---

Fixed four coordination faults: a coordinator that had already read a result with `agent_wait` is no longer woken for it again; a coordinator can spawn into a run it just created; `agent_send` accepts a participant id; and an agent reading status, events or waits without naming a run now sees only its own. The person's `dirijen agent status` still shows every run.
