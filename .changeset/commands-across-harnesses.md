---
'@dirijen/runtime': patch
'@dirijen/web': patch
'@dirijen/adapter-codex': patch
'@dirijen/adapter-pi': patch
'@dirijen/adapter-claude': minor
'@dirijen/exec': minor
'@dirijen/harness-kit': minor
---

Make `/compact` and other commands behave the same on every harness.

- A command reaches the harness as typed: injected context no longer goes in front of it.
- A command sent while a turn is running is queued, not steered into the turn as text.
- `/compact` is listed in the command menu wherever the harness can compact.
- Codex: `/compact` compacts instead of reaching the model, and compaction no longer
  hangs or cuts off the next reply on current app servers.
- Claude: compaction is shown in the transcript with its before and after sizes, the
  context meter no longer drops to zero afterwards, and the Compact action is available.
