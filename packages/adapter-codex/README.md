# @dirijen/adapter-codex

> Wraps Codex. Two wrappers, for two ways to drive it.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createCodexAppServer } from '@dirijen/adapter-codex';

const dirijen = await createDirijen({ adapters: [createCodexAppServer()] });
```

**Use `createCodexAppServer()`.** It drives `codex app-server` (JSON-RPC "lite" over stdio
— omitting the `"jsonrpc": "2.0"` header), with one long-lived thread per session. Steer,
interrupt, compaction, rollback and importing an existing thread (`thread/list`) all work on
that thread. The CLI's `--help` and its generated protocol bindings (`codex app-server
generate-ts`) are the reference.

`codexSpec` is the older exec wrapper (`codex exec --json`), one process per turn. It is
kept for one-shot runs (supporting `--model`, `--add-dir`, `--image`, `--output-schema`,
`--sandbox`, `resume`, `fork`, and `codex login`), and its event shapes are not
fixture-verified.
Both exports share one descriptor (`src/descriptor.ts`): the same id/name/homepage,
permission-mode table, thread policy table, and `orchestratorConsumerOAuth: 'discouraged'`
compliance footer, so choosing the exec fallback never changes compliance metadata. Setup,
catalogue reads, and native-history reads have bounded RPC waits (15s defaults), with the
native-history reader accepting a narrower `requestTimeoutMs` for synthetic/test hosts.

## What the app-server wrapper maps

| Protocol | Codex |
|---|---|
| session | one `thread` (`thread/start`, `thread/resume` or `thread/fork`) |
| MCP servers | per-session `config.mcp_servers` override on `thread/start`/`thread/resume`/`thread/fork`; merged over Codex config without editing `config.toml` (`capabilities.mcp: true`) |
| turn | `turn/start`; events until the matching native turn's `turn/completed`; overlapping consumers are refused and unfinished early returns request native interruption |
| steer / interrupt | `turn/steer` (to the active turn) / `turn/interrupt` |
| compact / rollback | `thread/compact/start`, a turn of its own carrying a `contextCompaction` item (also run for a typed `/compact`) / `thread/revert` |
| import | `thread/list` |
| models | `model/list` |
| approvals | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` |
| subagents | `collabAgentToolCall` (`spawnAgent`/`resumeAgent`/`followupTask` receiver threads, terminal `agentsStates`) and `subAgentActivity` items |
| background terminals | `thread/backgroundTerminals/list` reconciled at bootstrap/turn end; `stopTask` calls `thread/backgroundTerminals/terminate` (`capabilities.tasks`) |
| tool activity | `codexTools` (`src/codex-tools.ts`) normalizes `shell`, `apply_patch`/`patch`, `web_search`, `update_plan`, `collabAgentToolCall`, and MCP-prefixed tools into canonical `ToolActivity` |

Approvals offer *allow once*, *allow for session* (`acceptForSession`), *decline*
and *cancel*. Core enforces the session scope, so it holds even across a restart of
the harness, and a cancelled turn is a cancel, not a refusal.

Non-spawn collab calls (`wait`, `sendInput`, `sendMessage`, `interruptAgent`,
`closeAgent`, `listAgents`, `spawnAgent` aside) stay ordinary tool calls, so they
never open phantom subagent blocks; their `agentsStates` still closes children when
reported terminal. Background-terminal discovery uses Codex's experimental
`thread/backgroundTerminals/*` methods; an app-server without them degrades to no
background task blocks instead of failing the turn.

## Verified

- **Live** (`DIRIJEN_LIVE_CODEX=1`): two turns in one thread, the second remembers
  the first, and an interrupt stops a running turn in well under the grace period.
- **Session-scoped MCP** (codex-cli `0.162.1`): `thread/start` accepts
  `config.mcp_servers`, merges the override with existing Codex MCP config for that
  thread, connects the injected server (visible via `mcpServerStatus/list` with
  `threadId`), and leaves `config.toml` untouched. `codexSpec` (`codex exec`) stays
  config-only (`capabilities.mcp: false`) because exec has no launch flag for MCP.
- **Live approval** (`DIRIJEN_LIVE_CODEX=1`, 2026-11-29): a write outside the workspace
  raised `item/commandExecution/requestApproval`, with `accept`, `acceptForSession`,
  `decline` and `cancel` options. Approving it wrote the file.
- **Free live checks** (run whenever the CLI is installed): the model list and the
  native thread list.
- **Offline**: every notification, item and approval mapping is a pure function,
  tested in `test/mapping.test.ts`.

A live approval needs a turn the sandbox does not allow on its own (here, a write outside the
workspace). Whether Codex asks depends on the user's Codex configuration, so the test asserts on
the request, not on the wording.

## Known differences

- The CLI's own default model can be one the account cannot use. Pass `model`
  explicitly (the live test uses `gpt-6-luna`).
- On `createCodexAppServer()`, `images`, `modes`, `commands`, `login`,
  `nativeHistory`, `effort`, and `structuredOutput` are not wired (only `streaming`,
  `resume`, `fork`, `mcp`, `selectModel`, `compact`, `rollback`, `listNativeSessions`,
  and `permission` approvals). `setModel()` is a no-op because `turn/start` sends
  `turn.model` each turn.

## Tests

```bash
bun run test                                                    # tsc + offline mapping/argv + free app-server model/thread checks (requires codex binary)
DIRIJEN_LIVE_CODEX=1 bun test test/app-server-live.test.ts      # also real turns, interrupt, and approval API calls
```
