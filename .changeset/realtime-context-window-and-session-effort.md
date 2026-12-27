---
"@dirijen/protocol": minor
"@dirijen/adapter-claude": minor
"@dirijen/acp": minor
"@dirijen/adapter-pi": minor
"@dirijen/runtime": minor
"@dirijen/web-sdk": minor
"@dirijen/web": minor
---

Make context-window telemetry realtime and effort selectable before a session runs. The Claude adapter prefers per-turn `model_usage_since_last_result` and the final `usage.iterations` occupancy (falling back to cumulative `modelUsage`), inferring `1_000_000` for `[1m]` model ids; ACP and Pi `setModel` return refreshed `config`/`usage` events that the runtime folds and publishes over the SSE bus, while `setModel` clears the old window, seeds the new model's catalogue window, and resets learned efforts to unlearned (absent `availableEfforts`; `[]` still means learned-none). Warm-up now publishes its bootstrap events and `Session.availableEfforts` is optional until learned. The web client's `liveContext` guards against stale transcript windows after a model switch, counts only the post-usage streaming tail (including turn-1 window-only progress), flushes `usage` frames urgently, upserts warm-up results, and re-warms on model switches. Onboarding and Resume gain an effort picker (`EffortPill` with an `onboarding.effort` override seam plus compact dialog), and `resumeNative` accepts optional `model`, `permissionMode`, and `effort` launch facts.
