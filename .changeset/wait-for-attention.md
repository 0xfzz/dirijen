---
"@dirijen/web": minor
"@dirijen/web-sdk": minor
"@dirijen/runtime": minor
"@dirijen/platform": minor
"@dirijen/protocol": patch
---

Stop auto-denying unanswered asks in the web UI.

- **Behaviour change:** a permission ask or question now waits for an answer instead of being denied after 5 minutes. Set `--attention-timeout` or `DIRIJEN_WEB_ATTENTION_TIMEOUT_MS` to bound the wait; the card then counts down. A `.env` copied from the old example still sets `DIRIJEN_WEB_TURN_TIMEOUT_MS=300000`: delete that line to get the new default.
- A prompt sent with `interactive: false` and no `timeoutMs` is now resolved by `onNoAnswer` at once rather than after 5 minutes, and a `timeoutMs` of `0` or less can no longer leave such a prompt waiting forever.
- `turnTimeoutMs`, `--turn-timeout` and `DIRIJEN_WEB_TURN_TIMEOUT_MS` are deprecated aliases of the `attentionTimeout` names. `GET /api/info` reports `attentionTimeoutMs` and keeps `turnTimeoutMs`.
