# @dirijen/adapter-pi

> Wraps [Pi](https://github.com/earendil-works/pi) (`pi --mode rpc`) as a long-lived T2 adapter for the Dirijen Protocol.

Pi's RPC mode runs one subprocess over JSONL on stdin/stdout, supporting multi-turn sessions, mid-turn `steer`, `abort`, live model and thinking-level switches, manual `compact`, `bash` shell execution, image attachments, and extension UI dialogs (`select`, `confirm`, `input`, `editor`).

This is a **wrapper**: it translates one harness into the [Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about Pi; everything specific to Pi lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createPiAdapter } from '@dirijen/adapter-pi';

const dirijen = await createDirijen({ adapters: [createPiAdapter()] });
```

From the CLI: `dirijen adapters --adapter @dirijen/adapter-pi`.

## Capabilities

- **Long-lived sessions (`openSession`)**: keeps one `pi --mode rpc` process per session across turns, with `--session <id>` for resume and `--fork <id>` for branching.
- **Steer & interrupt**: `steer` sends `{ type: 'steer' }` mid-turn; `interrupt` sends `{ type: 'abort' }`.
- **Models & thinking level**: lists configured models via `get_available_models` (`provider/id`), switches models via `set_model`, and maps `thinkingLevel` to both `effort` and `configOptions` (`setConfig('thinkingLevel', ...)`, plus a live `setEffort`). Levels are per-model (`get_available_thinking_levels`): a non-reasoning model reports only `off`, which clears the option entirely and leaves any stale selection unapplied; a model switch re-reads the levels and republishes.
- **Compaction, shell & commands**: implements `compact`, `shell` (`bash` + `bash_execution_update`), and advertises slash commands from `get_commands`.
- **Extension UI attention**: translates `extension_ui_request` dialogs (`confirm`, `select`, `input`, `editor`) into Dirijen `AttentionRequest`s and forwards fire-and-forget `notify` / `setTitle` events.
- **Native sessions & history**: `listPiSessions` and `readPiHistory` read Pi's `~/.pi/agent/sessions/` JSONL store newest-first.
- **MCP discovery**: `listPiMcpServers` (`src/pi-mcp.ts`) reads built-in `mcp.json` and loads project `.pi/mcp.json` overrides only when trusted via `trust.json`, redacting secrets.
- **Subagents & background tasks**: Pi's core RPC protocol exposes neither child
  sessions nor background shell tasks (subagents are extension-provided, and the
  `bash` RPC command runs foreground with `abort_bash`), so this wrapper emits no
  `subagent.*` / `task.*` events for Pi core.

## Tests

```bash
bun run test
DIRIJEN_LIVE_PI=1 bun test test/live.test.ts
```
