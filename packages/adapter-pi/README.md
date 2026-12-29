# @dirijen/adapter-pi

> Wraps [Pi](https://github.com/earendil-works/pi) (`pi --mode rpc`) as a long-lived T2 adapter for the Dirijen Protocol.

Pi's RPC mode runs one subprocess over JSONL on stdin/stdout, supporting multi-turn sessions, mid-turn `steer`, `abort`, live model and thinking-level switches, manual `compact`, `bash` shell execution, image attachments, and extension UI dialogs (`select`, `confirm`, `input`, `editor`).

This is a **wrapper**: it translates one harness into the [Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about Pi; everything specific to Pi lives in this package. Shared adapter metadata, CLI vocabulary, paths, limits, and timeouts live in `src/descriptor.ts`, which the manifest/unit parity test keeps aligned with `dirijen.adapter.json`. Setup RPCs use the 10s `setupRequestMs` deadline; long-running turn and compaction calls keep their own lifecycles.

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
- **Models & thinking level**: lists configured models via `get_available_models` (`provider/id`), switches models via `set_model`, and maps `thinkingLevel` to both `effort` and `configOptions` (`setConfig('thinkingLevel', ...)`, plus a live `setEffort`). Levels are per-model (`get_available_thinking_levels`): a non-reasoning model reports only `off`, which clears the option entirely and leaves any stale selection unapplied; a model switch re-reads the levels and returns the refreshed `config` and `usage` (context window) events immediately.
- **Compaction, shell & commands**: implements `compact`, `shell` (`bash` + `bash_execution_update`), and advertises slash commands from `get_commands`.
- **Extension UI attention**: translates `extension_ui_request` dialogs (`confirm`, `select`, `input`, `editor`) into Dirijen `AttentionRequest`s and forwards fire-and-forget `notify` / `setTitle` events.
- **Native sessions & history**: `listPiSessions` and `readPiHistory` read Pi's `~/.pi/agent/sessions/` JSONL store newest-first. Missing roots are empty history; discovery/read failures remain failures rather than masquerading as missing sessions.
- **MCP discovery & session delivery**: `listPiMcpServers` (`src/pi-mcp.ts`) reads built-in `mcp.json` and loads project `.pi/mcp.json` overrides only when trusted via `trust.json`, redacting secrets. Session-scoped MCP (`SessionLaunch.mcpServers` / `RunOptions.mcpServers`) is delivered in memory: `buildLaunchArgv` (`src/pi-session-setup.ts`) adds `--extension` pointing at the shipped `src/pi-session-mcp-extension.ts`, `openPiSession` (`src/pi-session.ts`) passes the mapped specs as JSON in `DIRIJEN_PI_MCP_SERVERS`, and the extension calls `pi.registerMcpServer()` for each server (`exposure: 'direct'`). Registrations are never saved and user/project `mcp.json` files stay untouched; legacy `sse` entries and incomplete specs are skipped, and older Pi builds without `registerMcpServer` simply keep the session running without MCP.
- **Subagents & background tasks**: Pi's core RPC protocol exposes neither child
  sessions nor background shell tasks (subagents are extension-provided, and the
  `bash` RPC command runs foreground with `abort_bash`), so this wrapper emits no
  `subagent.*` / `task.*` events for Pi core.
- **Canonical tool activity**: `piTools` (`src/pi-events.ts`) maps Pi's native tool names
  (`read`, `write`, `edit`, `bash`, `grep`, …) onto `ToolActivity` for live events and
  classifies MCP tool identifiers (`mcp__<server>__<tool>`) as `mcp` with a dynamically
  derived `server / tool` label; `piToolFormats` owns Pi's payload aliases so the adapter
  does not depend on generic harness defaults. Native history folding merges call/result
  activity with `mergeToolActivity` (see [`@dirijen/harness-kit`](../harness-kit/README.md)).
- **Session internals**: `openPiSession` (`src/pi-session.ts`) is a thin facade over the
  single turn-state owner (`src/pi-turn-state.ts`), the per-turn/shell event channel router
  (`src/pi-event-channel.ts`), pure setup helpers (`src/pi-session-setup.ts`), and the
  existing pure event/model/UI/history/session modules. Characterization tests in
  `test/session-characterization.test.ts` pin announcement, manual compaction suppression,
  cancellation, and stale aborted-turn fencing.

## Tests

```bash
bun run test
DIRIJEN_LIVE_PI=1 bun test test/live.test.ts
```
