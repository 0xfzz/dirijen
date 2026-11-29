# @dirijen/adapter-claude

> Wraps Claude Code (`claude -p --output-format stream-json`) as an exec spec, with its stdio control channel.

Claude Code prints NDJSON and, with `--permission-prompt-tool stdio`, carries asks as `control_request` frames answered on stdin. Both are declared in `src/claude.ts` and `src/claude-control.ts`; core only sees a generic `ControlSpec`.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../core/AGENTS.md). Core knows nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/core';
import { claudeSpec } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapterSpecs: [claudeSpec] });
```

From the CLI: `dirijen adapters --adapter @dirijen/adapter-claude`.

## Verified

`claude` **2.1.332**, model `claude-opus-5-5`: live runs plus the fixtures in `test/fixtures/`.

## Long-lived sessions

The spec declares a `session` block, so core keeps **one `claude -p` process per
conversation**, not one per turn. Each turn is a `user` frame on stdin, and the
session's control operations are `control_request` frames the CLI answers:

| Operation | Frame (`request.subtype`) | Verified |
|---|---|---|
| turn | `user` message | live: the second turn recalls the first |
| set model | `set_model` | live: the CLI answers `control_response` `success` |
| set mode | `set_permission_mode` | the subtype is in the CLI binary; not run live |
| interrupt | `interrupt` | live: the turn ends `cancelled`, well inside the grace period |

Native sessions are read from `~/.claude/projects/<encoded cwd>/<id>.jsonl`, so an
existing Claude conversation can be imported and continued.

An approval may carry the input the user edited (`approved` with `input`), which is sent
back as the CLI's `updatedInput`.

## Tests

```bash
npm test                                          # offline
DIRIJEN_LIVE_CLAUDE=1 node --test test/live-session.test.ts   # real API calls
```

Offline tests cover fixture replay, argv shapes and the harness's own `--help`
(skipped when the binary is not installed).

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

`pushArg` pushed the flag and *then* checked for a value — so calling with no model
and no add-dirs emitted `--model --add-dir`, and Claude reported *"unrecognized
model (--add-dir)"*.

**Fix:** a missing optional value emits **zero tokens**.
