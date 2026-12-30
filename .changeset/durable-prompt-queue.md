---
"@dirijen/protocol": minor
"@dirijen/runtime": minor
"@dirijen/web": patch
"@dirijen/coordination": patch
---

Queued prompts are no longer lost silently.

- Waiting prompts are journaled in `dirijen.db`. A new `prompt.dropped` event, shown in the thread, reports each one that will never run: after a restart, on session close or shutdown, or when its dispatch fails. Queued input is never replayed.
- One prompt that fails to start no longer rejects the rest of the session's queue, and a prompt that loses the race for the session stays queued.
