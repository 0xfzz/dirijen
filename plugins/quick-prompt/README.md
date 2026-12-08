# `@dirijen-plugins/quick-prompt`

Workspace plugin that renders customizable quick-prompt chips above the composer (`composer.above`).

## Features

- **Above-composer strip (`src/quick-prompt-bar.tsx`):** Single-row chip strip with default prompts (`Continue`, `Run tests`, `Summarize changes`) and a compact `+` manage trigger.
- **Flexible actions:**
  - **Click:** Inserts the prompt into the composer (or sends immediately when configured with `Send now`).
  - **Shift+Click:** Sends immediately (queues automatically when a turn is running).
  - **Alt+Click:** Appends to the current composer draft.
- **Persistent configuration (`src/server.ts`):** Saves prompts in `ctx.scopedDb` (`global` scope) across reloads, supports optional workspace-specific filtering, and broadcasts live updates via `prompts.updated` SSE events (`ctx.events.publish`).

## Routes & Capabilities

- **Capabilities:** `ui:slots`, `composer:providers`, `wire:routes`, `events:publish`
- **Mounted endpoints (`/api/plugins/quick-prompt`):**
  - `GET /prompts` — Read saved quick prompts (or defaults when uncustomized).
  - `PUT /prompts` — Validate and persist `{ items }`.
  - `POST /prompts/reset` — Restore default quick prompts.

## Build & Test

```bash
bun run --cwd plugins/quick-prompt typecheck
bun run --cwd plugins/quick-prompt build
bun test ./plugins/quick-prompt/test/quick-prompt.test.ts
```
