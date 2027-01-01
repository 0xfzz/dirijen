# @dirijen/adapter-claude

> Wraps Claude Code (`claude -p --output-format stream-json`) as an exec spec, with its stdio control channel.

Claude Code prints NDJSON and, with `--permission-prompt-tool stdio`, carries asks as `control_request` frames answered on stdin. Both are declared in `src/claude.ts` and `src/claude-control.ts`; core only sees a generic `ControlSpec`.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapters: [createClaudeAdapter()] });
```

You can also pass `claudeSpec` to `defineExecAdapter(claudeSpec)` from `@dirijen/exec`.
From the CLI: `dirijen adapters --adapter @dirijen/adapter-claude`.

## Verified

`claude` **2.1.332**, model `claude-opus-5-5`: live runs plus the fixtures in `test/fixtures/`.

## Long-lived sessions

The spec declares a `session` block, so `@dirijen/exec` (`openExecSession`) keeps **one
`claude -p` process per conversation**, not one per turn. Each turn is a `user` frame on
stdin, and the session's control operations are `control_request` frames the CLI answers:

| Operation | Frame (`request.subtype`) | Verified |
|---|---|---|
| turn | `user` message | live: the second turn recalls the first |
| set model | `set_model` | live: the CLI answers `control_response` `success` |
| set mode | `set_permission_mode` | the subtype is in the CLI binary; not run live |
| interrupt | `interrupt` | live: the turn ends `cancelled`, well inside the grace period |

Also implemented in this wrapper:

- **Native sessions & history:** `listClaudeSessions` (`src/claude-sessions.ts`) scans
  `~/.claude/projects/*/*.jsonl` using `last-prompt` / `summary` and real `line.cwd`;
  `readClaudeHistory` (`src/claude-history.ts`) pages a conversation's JSONL transcript
  newest-first, folding `assistant` chunks and pairing `tool_result` blocks onto `tool_call`.
  Missing transcript roots are empty history; discovery/read failures remain visible.
- **Interactive attention & slash commands:** when running interactively (or in a long-lived
  session), `--input-format stream-json --permission-prompt-tool stdio` handles tool
  permissions, `AskUserQuestion` (`question`), and `EnterPlanMode`/`ExitPlanMode` (`plan`),
  while `system/init` `slash_commands` populates `commands`.
- **Model catalogue & context accounting:** `models.known` lists concrete Claude IDs plus
  `opus`, `sonnet`, `haiku`, and `fable` aliases; per-turn `usage.contextTokens` sums turn
  input + cache tokens while `usage.contextWindow` comes from `modelUsage`.
- **Subagents & background tasks:** `--forward-subagent-text` forwards subagent
  text/thinking/tool frames with `parent_tool_use_id`; those frames are tagged with
  that `agentId` so child work stays out of the main thread, and `system/task_*`
  frames map subagent lifetimes (`subagent.started`/`finished`, progress as
  `tool.progress`) plus background shell/monitor/workflow tasks
  (`task.started`/`updated`/`finished`). `stopTask` uses the CLI's `stop_task`
  control request (`capabilities.tasks`).
- **Compaction:** the CLI runs `/compact` itself. Its `status` and `compact_boundary` lines map
  to `compaction` events, and `compact()` sends the same command between turns.
- **Fork, MCP & options:** supports `--fork-session`, `--mcp-config`, `--effort`, and `--add-dir`,
  plus MCP discovery/redaction in `src/claude-mcp.ts` (`extractClaudeMcpServers`,
  `listClaudeMcpServers` from `~/.claude.json` and `<cwd>/.mcp.json`).
- **Canonical tool activity:** `claudeTools` (`src/claude-tools.ts`, sharing the pure classifier in
  `src/claude-tools-pure.ts` with the native-transcript parser) maps Claude tool names and
  payloads onto `ToolActivity`; the exec builder attaches it to `tool.call` / `tool.result`
  events (see [`@dirijen/harness-kit`](../harness-kit/README.md)).
  Claude's file-path/edit/write field aliases are declared as a `ToolPayloadFormat` on the
  spec, and MCP names classify through `@dirijen/protocol`'s canonical `isMcpToolName` /
  `formatMcpToolName`. Launch names, config paths, timeouts, and manifest metadata live in
  `src/descriptor.ts` and are pinned against `dirijen.adapter.json` by a parity test.

An approval may carry the input the user edited (`approved` with `input`), which is sent
back as the CLI's `updatedInput`.

## Tests

```bash
bun run test                                                  # tsc + offline suites + --help checks
DIRIJEN_LIVE_CLAUDE=1 bun test test/live-session.test.ts      # real API calls
```

Offline tests cover fixture replay, argv shapes, control frames, commands, model catalogue,
native sessions, history paging, session lifecycle, and `claude --help` checks (skipped when
the binary is not installed).

## Field notes: `claude` 2.1.332

### 6. Two rules with the same predicate — the second is dead

`usage` and `turn.completed` both used `when: (l) => l.type === 'result'`.
First-match-wins meant **`turn.completed` never fired**, so the turn never ended.

This was the **same class of bug as opencode's #1**. It cannot be caught
statically — two `when` functions have no textual form to compare — so it is the
fixture replay that catches it: `claude-run` asserts the turn actually completes.

### 7. `tool.result` was never mapped

Every Claude tool card stayed `in_progress` forever and the tool's output was
discarded. Claude reports the same `tool_use_id` back on a `user`/`tool_result`
line.

**Fix:** map `tool.result` from that line (with a `failed` variant keyed on
`is_error == true`).

### 8. A dangling flag ate the next flag's value

`pushArg` (now in `@dirijen/exec`'s launch builder) pushed the flag and *then* checked for a
value — so calling with no model and no add-dirs emitted `--model --add-dir`, and Claude
reported *"unrecognized model (--add-dir)"*.

**Fix:** a missing optional value emits **zero tokens**.
