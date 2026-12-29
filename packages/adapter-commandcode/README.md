# @dirijen/adapter-commandcode

> Wraps Command Code (`command-code acp`) over ACP, using `@dirijen/acp`.

Command Code exposes an ACP server (`command-code acp`) with long-lived sessions,
permission prompts, modes, model and effort pickers, slash commands, MCP servers,
sessions and history. The adapter keeps the same tools, skills, permission engine,
and transcript store as the Command Code terminal.

This is a **wrapper**: everything specific to Command Code lives in this package;
the protocol and runtime know nothing about it. The ACP transport is the separate
`@dirijen/acp` toolkit.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createCommandCodeAdapter } from '@dirijen/adapter-commandcode';

const dirijen = await createDirijen({ adapters: [createCommandCodeAdapter()] });
```

From the CLI: `dirijen adapters --adapter @dirijen/adapter-commandcode`.

By default the adapter launches `command-code acp`. Override the executable with the
`binary` setting (`cmd` or `cmdc` on native Windows, or a custom path), plus optional
`extraArgs` and `env` entries.

## Verified

`command-code` **1.100.1** (ACP protocol version 1), checked against the installed CLI
bundle and documented ACP surface; offline tests use synthetic fixtures with neutral
paths under `test/fixtures/`.

Implemented:

- Long-lived ACP sessions and one-shot `run()` through `defineAcpAdapter`; resume via
  `session/resume` (replays via `session/load` fallback) and cancel via `session/cancel`.
- Models from the `session/new` handshake (`models.availableModels`/`currentModelId`)
  and `command-code --list-models`; model switching uses `session/set_config_option`
  (`configId: "model"`) so the refreshed `configOptions` keep per-model effort levels
  (Command Code's `session/set_model` returns `{}` and would drop them). Listed models
  get their display names from Command Code's cached model catalog
  (`~/.commandcode/cache/model-catalog/v1`, refreshed by `--list-models`), falling back
  to the bare id when that cache is unavailable.
- Reasoning effort from Command Code's `thought_level` config option (`id: "effort"`),
  set through `session/set_config_option`.
- Permission modes: `ask → default`, `accept-edits → auto-accept`, `plan → plan`,
  `bypass → bypass`, plus the extra `dont-ask → dont-ask` mode through
  `session/set_mode`.
- Structured permission prompts (`allow_once`, `allow_always`, `reject_once`,
  `reject_always`) with command/path fields read from Command Code's `toolCall`
  (`title`, `rawInput.command`, `locations[0].path`).
- Slash commands from live `available_commands_update`, plus offline discovery of
  project/user `.commandcode/commands/*.md` and `.commandcode`/`.agents` skills
  (`skill:` prefix).
- ACP MCP servers (stdio and streamable HTTP; Command Code does not support SSE),
  images, code/embedded context attachments, usage/context updates and availability
  of `/compact`.
- `/compact` synthesized from Command Code's command response plus its post-compaction
  `usage_update` (`fromTurn`, with pre-compaction usage held).
- Adapter markers for Command Code's singular `config_option_update` and `plan`
  `session/update` frames (the base ACP toolkit expects `config_options_update` and
  `plan_update`).
- Subagent lifetimes reconstructed from the `agent` / `agent_output` tool frames:
  foreground spawns open and close on their call/result, background launches open
  when the launch result names the native `agent_id`, `agent_output`
  wait/status/kill results close them, and `subagent_progress` content streams as
  `tool.progress` on the spawn call. (Command Code's ACP server does not translate
  its own `subagent_start` / `subagent_stop` agent events.)
- Background shell/monitor tasks reconstructed from the `shell_command` /
  `powershell` (`run_in_background`) and `monitor_command` results: launches open
  `task.started` (with reported `PID` tracked through `taskLiveness`),
  `shell_output` / `task_output` / `monitor_events` / `shell_tasks` results update
  or close them, and successful `kill_shell` / `task_stop` closes them cancelled.
  ACP exposes no external task-stop method, so `stopTask` stays unavailable.
- Native session discovery (`~/.commandcode/projects/*/*.jsonl` v3 headers + meta, streamed
  line-by-line) and paged native history (`foldCommandCodeTranscript`, tool-call/result
  attachment, active-branch parent chain, malformed-line tolerance).
- Canonical tool activity: `commandCodeTools` (`src/commandcode-tools.ts`) maps Command Code's
  native tool frames (`run_command`, `read_file`, `write_file`, `edit_file`, `agent`,
  `shell_output`, …) onto `ToolActivity` through the ACP spec's `tools` field, owns its
  payload aliases in `commandCodeToolFormats`, and classifies `mcp__`/`mcp:` identifiers with
  the protocol naming helpers (see [`@dirijen/harness-kit`](../harness-kit/README.md)).
- Streaming native reads: session discovery and history consume `AdapterCtx.fs.readLines`
  through `src/commandcode-transcript.ts` instead of loading each transcript as one string;
  sidecars remain small direct reads. Missing roots return empty history, while genuine
  discovery/read failures are propagated rather than flattened into an empty transcript.
  Adapter metadata, paths, CLI args, limits, and timeouts live in `src/descriptor.ts` and are parity-tested with `dirijen.adapter.json`.

Deliberate boundaries:

- Command Code routes `ask_user_question` and plan approval through
  `session/request_permission` as choice prompts with `option_N` allow options; they
  appear as selectable permission-style choice prompts (there is no distinct question
  update frame). The option round-trip is covered by tests.
- ACP has no fork/rollback/structured-output/shell/stop-task methods in this adapter;
  no fork capability is claimed. Native history supports current v3 transcripts (v1/v2
  legacy files yield an empty history gracefully); headless `entrypoint: "print"`
  sessions are hidden from the importable list but still readable by explicit id.
- Offline MCP server listing and recall integration install/inspect helpers are not
  implemented; live ACP MCP delivery works.

## Tests

```bash
bun run test                     # tsc + offline property tests, fixture replay, native history, compact
DIRIJEN_LIVE_COMMANDCODE=1 bun run test  # also probe/run against an installed, logged-in command-code
```

## Field notes: command-code 1.100.1

- Command Code's ACP `session/new` result carries `models` (`availableModels` with
  `modelId`, `name`) and `configOptions` (`model` + `thought_level` `effort`), plus
  `modes` (`default`, `auto-accept`, `plan`, `dont-ask`, `bypass`). The adapter reads
  models from `models`, filters the duplicated model option out of generic config, and
  keeps the effort option mapped to `thought`.
- Model changes are sent as `session/set_config_option` (`model`) rather than
  `session/set_model` because only the config-option path answers with refreshed
  `configOptions`; without that answer the handshake would discard the effort option.
- Command Code sends `sessionUpdate: "config_option_update"` (singular) and
  `sessionUpdate: "plan"` (singular); both have adapter markers so they normalize to
  typed `config` and `plan` events instead of `raw`.
- ACP requires one process per project directory; the wrapper follows the session's
  `cwd` on each launch/resume and reports Command Code's own refusal when a process is
  reused for another project.
- Headless API-key auth (`COMMAND_CODE_API_KEY`) and browser login
  (`command-code login`, stored in `~/.commandcode/auth.json`) are both reported by the
  probe; `status --json` is parsed when available and ignored when its shape changes.
