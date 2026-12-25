# @dirijen/adapter-agy

> Wraps Antigravity (`agy acp`) over ACP, using `@dirijen/acp`.

agy has no exec-mode approval channel, so this wrapper drives it over ACP (JSON-RPC 2.0 over stdio), where it can genuinely ask mid-turn. **Choosing ACP is this wrapper's decision**: the protocol does not know ACP exists. The ACP transport is the separate `@dirijen/acp` toolkit.

Its auth footer is `orchestratorConsumerOAuth: 'prohibited'`: agy refuses machine-generated prompts on consumer OAuth. Core records this footer but does not enforce it, so a script that drives agy with machine-generated prompts on consumer OAuth is outside what this wrapper supports.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createAgyAdapter } from '@dirijen/adapter-agy';

const dirijen = await createDirijen({ adapters: [createAgyAdapter()] });
```

From the CLI: `dirijen adapters --adapter @dirijen/adapter-agy`.

## Verified

`agy` **1.5.19**, model `gemini-4-hydrogen-high`: live ACP runs plus the fixtures in `test/fixtures/`.

- Long-lived sessions (`DIRIJEN_LIVE_AGY=1`): memory across turns in one session with a
  stable native id, and an interrupt that ends a held turn as `cancelled`. The one-process
  guarantee is covered by the fake-agent tests in `packages/acp/test/session.test.ts`.
- Permission modes (`ask`, `accept-edits`, `plan`, `bypass`) mapped to `session/set_mode`,
  plus model listing via `agy models`.
- The `thought_level` config option (low/medium/high/xhigh) is surfaced as the session's
  thinking level and set via `session/set_config_option` (verified live against `agy acp`).
- Native session listing (`src/agy-sessions.ts`, enriching `agy conversations list` with
  `cwd` from `conversation_summaries.db` / `conversation_metadata.json`) and native history
  paging (`src/agy-history.ts`, reading SQLite protobuf steps from
  `~/.gemini/<app>/conversations/<id>.db`).
- MCP discovery (`src/agy-mcp.ts`, reading `~/.gemini/antigravity/mcp_config.json` with
  `agy mcp list` fallback and secret redaction).
- Background `run_command` tasks: the still-running result opens `task.started`
  (with the reported task id/description), the injected finished/cancelled system
  message closes `task.finished` (a "stabilized" wake stays open).
- Subagent tools: agy exposes `invoke_subagent` / `manage_subagents` as ordinary
  ACP tool calls (it has no child-session frame channel over ACP), so those render
  as tool cards rather than separate `subagent` blocks.
- Canonical tool activity: `agyTools` (`src/agy-tools.ts`) maps Antigravity's native tool
  labels (`read_file`, `write_file`, `edit_file`, `run_command`, `grep_search`, `ask_question`,
  `search_web`, …) onto canonical `ToolActivity` through the ACP spec's `tools` field (see
  [`@dirijen/harness-kit`](../harness-kit/README.md)).
  Its `ToolPayloadFormat` declares Antigravity's payload aliases (`Path`, `TargetFile`,
  `TargetContent`, `ReplacementContent`, `CodeContent`, …), and MCP names classify through
  `@dirijen/protocol`'s canonical helpers. Launch names, app-data paths, timeouts, and manifest
  metadata live in `src/descriptor.ts` (pinned by a parity test). The background marker lives in
  `src/agy-markers.ts` and extracts update text through `@dirijen/acp`'s shared
  `textsFromAcpUpdate`.

## Tests

```bash
bun run test                     # tsc + offline specs, ACP fixture replays, question mapping, models, native sessions, and history
DIRIJEN_LIVE_AGY=1 bun run test  # also run live ACP session tests against agy
```

## Field notes: `agy` 1.5.19 — the one that can ask

`agy` has no exec-mode approval channel — `--dangerously-skip-permissions` is
all-or-nothing — so the **only** way it can ask is ACP. Implementing that transport
closed the last real gap in the design.

### 9. A question is not a permission prompt

`agy`'s `ask_question` is emitted as an ordinary `tool_call` and the turn then
**ends**; `session/request_permission` instead **blocks**. My first implementation
mapped only the permission case, so a question would have been rendered as a tool
card and the user would **never have been asked**.

**Fix:** the `behaviour` field (`blocking` | `turn-ending`), declared per harness.

**And the mapping is data, not code.** The first fix hardcoded `ask_question`,
`is_multi_select` and `args.CommandLine` inside `@dirijen/acp`'s transport — which broke
the boundary rule and meant a **second** ACP harness would have had its question
silently rendered as a tool card. Each ACP wrapper now declares its own vocabulary
(`attention.question`, `attention.permission` in `src/agy.ts`), keeping
`packages/acp/src/transport/` free of harness names (just as `packages/protocol`,
`packages/runtime`, and `packages/exec` enforce agnosticism in tests).

`test/question.test.ts` (`Q1` and `Q2`) verifies `questionFromUpdate` against captured
`ask_question` updates and ordinary tool calls.

### 10. `stopReasonP is not defined`

A mechanical edit deleted a `const` while leaving its use, so the turn *completed
correctly* and then the generator **crashed afterwards** — reporting `errored` for a
turn that had actually worked. The transcript and the tool result were already
correct, which is what made it confusing.

**Fix:** covered by the strict typecheck and by a live run (a gen that throws after
`turn.completed` is a real failure mode, not a type error the tests would catch).

### 11. The model was silently ignored

The ACP transport copied the requested model into our own `session.started` event
but **never sent it to the harness**. A user who picked a model got a different one
with no error. Separately, `session/set_model` does not survive a new process
(verified: after `session/load`, `agy` reverts to its default), so `@dirijen/acp`
re-sends it whenever establishing or reopening a session (`openAcpSession`) and on
every one-shot `runAcp` turn.

**Fix:** see [06 — Models](../protocol/docs/06-models.md). The bug class is now a typed refusal:
an adapter that declares no way to select a model returns `MODEL_UNSUPPORTED`
rather than pretending.
