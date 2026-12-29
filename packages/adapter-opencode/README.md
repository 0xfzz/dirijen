# @dirijen/adapter-opencode

> Wraps OpenCode. Two wrappers, for two ways to drive it.

- **`createAdapter()`**: the package's default export, and the BYOH factory. `opencode acp` over ACP
  (`@dirijen/acp`) with the host's launch settings folded in.
- **`opencodeSpec`**: `opencode run --format json`, one process per turn, as a named exec-spec export.
  Kept for explicit one-shot callers; it is no longer the default export, so `--adapter
  @dirijen/adapter-opencode` loads the long-lived ACP wrapper.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../protocol/AGENTS.md). The protocol and runtime know nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createOpencodeAdapter } from '@dirijen/adapter-opencode';

const dirijen = await createDirijen({ adapters: [createOpencodeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'opencode', cwd: process.cwd() });
```

From the CLI, the one-shot exec spec: `dirijen adapters --adapter @dirijen/adapter-opencode`.

## Isolation

`createAdapter({ configDir, dataDir })` sets `XDG_CONFIG_HOME` and `XDG_DATA_HOME` on every
spawned OpenCode process and on probes. The auth file probe resolves
`$XDG_DATA_HOME/opencode/auth.json` (falling back to
`$HOME/.local/share/opencode/auth.json` when `XDG_DATA_HOME` is unset or blank), so a custom
`dataDir` does not read the host account's credentials.

## Verified

`opencode` **2.4.3** (and earlier **1.18.35**), live (`DIRIJEN_LIVE_OPENCODE=1`):

- memory across turns in one session (`session/new` / `session/resume` / `session/fork`), and a stable native id;
- a live mode switch (`session/set_mode`) and a live model switch via ACP Config Options (`session/set_config_option` with `configId: 'model'`, replacing v1's removed `session/set_model`);
- handshake `configOptions` parsing for `availableModels` + current model;
- the `effort` config option (`thought_level`: low/medium/high/xhigh/max/default, per-model variants) is surfaced as the session's thinking level and set via `session/set_config_option` — a model without variants advertises none, and the level is left unapplied;
- an unknown mode and an unknown model are both refused by the harness, as errors;
- an interrupt ends a held turn as `cancelled`, and the session goes on;
- `/compact` is sent as an ACP prompt, and the harness's `compaction_update` plus its
  following `usage_update` become one transcript divider and a fresh meter reading;
- a permission ask raises a real `session/request_permission` with `allow_once`, `allow_always`, and `reject_once` options;
- native session listing via `opencode acp` `session/list` (`opencode db` was removed in v2). `opencode session export` is streamed through the injected child-output port rather than accumulated and parsed as one JSON document. Both legacy and v2 exports preserve the shared newest-first paging and tool-payload folding. Input nesting and scalar budgets reject hostile exports, and a malformed or truncated export never produces a partial history page. One entry and retained payload bytes remain uncapped; this is a bounded history window, not a guarantee that arbitrary individual messages are small.
- MCP config discovery (`src/opencode-mcp.ts`, merging user + project JSON/JSONC configs with secret stripping);
- **subagents as child sessions**: opencode answers the parent's `session/prompt` while a child it
  spawned is still working. With `initialize.clientCapabilities._meta['opencode/child-session-updates']`
  announced, the child's frames arrive on `opencode/session/child_update`
  (`status` created/running/completed, or a nested `session/update`), and the transport keeps the turn
  open until the child reports done — so a turn no longer looks finished mid-run;
- **provider retries**: `session_info_update._meta['opencode/retry']` becomes a `retry` block instead of
  being dropped, so a stalled provider reads as "retrying" rather than as a dead turn;
- **background shell tasks**: a completed shell call whose metadata still says
  `status: 'running'` with a `shellID`/`pid` opens a `task.started` block; the
  harness's background-result wake text and PID liveness close it (`task.finished`),
  and the ACP transport holds the turn while it runs (opencode exposes no separate
  task-stop method over ACP, so `stopTask` stays unavailable);
- **the `question` tool**: opencode asks the client for a form (`elicitation/create`) and BLOCKS on the
  answer. The wrapper announces `clientCapabilities.elicitation.form`, maps the request's JSON-Schema
  form onto a `form` attention card (its `oneOf: [{ const }]` choice arms read as `enum`, so the options
  render as a select), and returns the filled values — the turn resumes in place. Without the
  announcement opencode cancels its own question and tells the model to guess
  (`The question couldn't be shown to the user in this client…`).

Captured live: `test/fixtures/acp-opencode-child-session.ndjson` is one prompt that delegated to the
`subagent` tool — the prompt replied at 9.7 s, the child's work continued to 12.1 s — and
`test/fixtures/acp-opencode-form.ndjson` is the `question` tool's form request.

The exec spec (`opencode run --format json`) handles v2's `part.id`, `part.state.title`, and `error.message` alongside v1 fixtures.

Both the ACP spec and the exec spec use `opencodeTools` (`src/opencode-tools.ts`) to normalize
OpenCode's native tool names (`read`, `write`, `edit`/`patch`, `bash`/`shell`, `grep`/`glob`,
`webfetch`, `task`, `todowrite`, `question`, …) onto canonical `ToolActivity` before events are
emitted (see [`@dirijen/harness-kit`](../harness-kit/README.md)).
The spec's `ToolPayloadFormat` carries OpenCode's camelCase file aliases (`filePath`,
`oldString`, `newString`) and `metadata.filediff` result shape, while MCP names classify
through `@dirijen/protocol`'s canonical helpers. Launch names, XDG paths, timeouts, list
limits, and manifest metadata live in `src/descriptor.ts` (pinned by a parity test). Vendor
markers share `textsFromAcpUpdate` from `@dirijen/acp` instead of copying update-text
walking.

The ACP path is replayed offline from `test/fixtures/acp-opencode-session.ndjson` (two turns and
the permission ask) by `test/fixture-acp-session.test.ts`; compaction is replayed from
`test/fixtures/acp-opencode-compact.ndjson` by `test/fixture-compact.test.ts`; the child-session
channel is replayed from `test/fixtures/acp-opencode-child-session.ndjson` by
`test/acp-subagents.test.ts`, and the form ask from `test/fixtures/acp-opencode-form.ndjson` by
`test/acp-form.test.ts`.

## Tests

```bash
bun run test                          # tsc + bun test: fixture replays, argv shapes, the exec help check
DIRIJEN_LIVE_OPENCODE=1 bun run test  # also the live ACP session, against a real model (costs tokens)
```

Known difference: the first turn of a session can be slow on a free model. One run took about
4 minutes, a rerun about 16 seconds, and later turns about 3 to 4 seconds. The cause was not
found; it looked like a provider delay.

## Not supported yet

- **Harness-side permission memory.** A permission the user grants "always" in the harness is not
  reflected in core's `allow_session` scope.

## Field notes: `opencode` 1.18.35 — the first spec against a real binary

`opencode` was the first spec exercised against the actual binary, and it
falsified four things that looked fine on paper.

### 1. A broad rule swallows a narrow one (the turn end vanished)

`rules` is **first-match-wins**. A catch-all `usage` rule
(`when: (l) => l.type === 'step_finish'`) sat *before* `turn.completed` and **ate
the turn end entirely** — the turn never finished.

**Fix:** ordering is the author's job. `checkRules` in `@dirijen/exec` now
refuses at load time the one case that is provable once predicates are functions —
an unconditional rule that is not `drop` and is not last, since it swallows every
rule after it. A rule that is merely *narrower* than a later one has no textual
predicate to compare, so the fixture replay is what catches it.

### 2. A field that is on every line matched every line

OpenCode puts the session id on **every** line, so "announce the session when this
field exists" (`when: (l) => l.sessionID !== undefined`) matched everything — and,
being first, swallowed all text and tools.

**Fix:** the session is announced on `step_start`, which is a real lifecycle marker
(`when: (l) => l.type === 'step_start'`). The lesson: a predicate on a field's
*presence* is a trap when the harness spreads that field across every frame.

### 3. One line can carry two facts

The final `step_finish` holds both the turn end **and** that step's tokens. Since
one line yields one event, the totals would be dropped.

**Fix:** the totals ride on `turn.completed.usage` via nested `set` keys
(for example `'usage.inputTokens'`, `'usage.contextTokens'`).

### 4. A one-shot run resumed a stranger's conversation

Session ids restarted at `ses_1` in every process and **collided** with the session
persisted from an earlier run — so `dirijen run` silently *continued* that old
conversation and answered with its stale context.

**Fix:** ids from a one-shot run are checked against the store; a collision no
longer adopts the old session.

### 5. `spawn(cwd:)` does not move `PWD`

The child's working directory changes, but the **inherited `PWD` env var still
points at our directory**. OpenCode resolves its project root from `PWD`, so it
read the wrong folder and reported a file as missing that was right there.

**Fix:** `@dirijen/exec`'s `spawnExecChild` (called by `runExec`) and `@dirijen/acp`
both set `PWD` to match `cwd`. **Fixture replay could never catch this — only a
live run could.**
