# `@dirijen-plugins/quick-prompt`

Workspace plugin that renders customizable quick-prompt chips in the composer tray (`composer.tray`).

## Features

- **Above-composer strip (`src/quick-prompt-bar.tsx`):** Single-row chip strip with default prompts (`Continue`, `Run tests`, `Summarize changes`) and a compact `+` manage trigger (also accessible via the composer `+` menu / `quick-prompt.manage` command).
- **Multi-pane safe targeting:** Reads `useScope()` + `useHostStore()` and targets only the active/invoking composer pane (`TextBufferCapability`) via `sdk.composer.loadPrompt(..., { scope })`.
- **Flexible actions:**
  - **Click:** Inserts the prompt into the composer (or sends immediately when configured with `Send now`).
  - **Shift+Click:** Sends immediately (queues automatically when a turn is running).
  - **Alt+Click:** Appends to the current composer draft.
- **Zero-server persistence:** Stores prompts via `usePluginStorage('prompts', { scope: 'global', defaultValue, normalize })`, backed by the host's `/api/plugins/quick-prompt/kv` endpoint and `plugin.kv.updated` SSE sync without any custom `server.ts` (the `normalize` validator is required and rejects malformed stored data).

## Capabilities

- **Capabilities:** `ui:contribute`, `commands:register`, `storage:kv`
- **Slot context & limits:** `composer.tray` payloads are parsed through the shared
  `@dirijen/web-sdk` slot-context decoder; prompt limits live in `QUICK_PROMPT_LIMITS`
  (`src/shared.ts`). The plugin declares no manifest `settingsSchema`.

## Build & Test

```bash
bun run --cwd plugins/quick-prompt typecheck
bun run --cwd plugins/quick-prompt build
bun test ./plugins/quick-prompt/test/quick-prompt.test.ts
```
