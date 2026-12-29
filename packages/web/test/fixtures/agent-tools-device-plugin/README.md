# Agent-tools device fixture

Synthetic `example-home-camera` plugin used by `agent-tools-plugin*.test.ts`.

- Capabilities: `agent:tools`, `storage:kv`
- Tools: `status` (read-only), `pause({ minutes? })`, `resume`
- State: `plugin_kv` global (`pausedUntil`) + session (`actionCount`, `lastTool`) plus in-memory fixture state.

All identifiers are synthetic; no real device or endpoint is referenced.

The checked-in `dist/server.mjs` is the canonical fixture module, not a generated artifact. The root `.gitignore` explicitly re-includes this fixture directory so fresh worktrees retain the runtime required by `dirijen.plugin.json`.
