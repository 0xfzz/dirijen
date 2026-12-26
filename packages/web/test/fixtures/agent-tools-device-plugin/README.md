# Agent-tools device fixture

Synthetic `example-home-camera` plugin used by `agent-tools-plugin*.test.ts`.

- Capabilities: `agent:tools`, `storage:kv`
- Tools: `status` (read-only), `pause({ minutes? })`, `resume`
- State: `plugin_kv` global (`pausedUntil`) + session (`actionCount`, `lastTool`) plus in-memory fixture state.

All identifiers are synthetic; no real device or endpoint is referenced.
