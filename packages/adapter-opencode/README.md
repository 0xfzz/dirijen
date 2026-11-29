# @dirijen/adapter-opencode

> Wraps OpenCode. Two wrappers, for two ways to drive it.

- **`createOpencodeAdapter()`**: `opencode acp` over ACP (`@dirijen/acp`). Runs and long-lived
  sessions: one process per conversation, memory across turns, live model and mode changes,
  interrupt, and permission asks. Use this.
- **`opencodeSpec`**: `opencode run --format json`, one process per turn, as an exec spec. Kept
  for one-shot runs. It is the default export, so `--adapter @dirijen/adapter-opencode` still
  loads it.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../core/AGENTS.md). Core knows nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/core';
import { createOpencodeAdapter } from '@dirijen/adapter-opencode';

const dirijen = await createDirijen({ adapters: [createOpencodeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'opencode', cwd: process.cwd() });
```

From the CLI, the one-shot exec spec: `dirijen adapters --adapter @dirijen/adapter-opencode`.

## Verified

`opencode` **1.18.35**, live on 2026-11-29 (`DIRIJEN_LIVE_OPENCODE=1`):

- memory across turns in one session, and a stable native id;
- a live mode switch (`plan`) and a live model switch;
- an unknown mode and an unknown model are both refused by the harness, as errors;
- an interrupt ends a held turn as `cancelled` in about 2.7 s, and the session goes on;
- a shell read of a file outside the project raises a real permission request, with
  `allow_once`, `allow_always` and `reject_once` options.

The exec spec was verified against the same version earlier (fixtures in `test/fixtures/opencode-*.ndjson`).

The ACP path is replayed offline from `test/fixtures/acp-opencode-session.ndjson` (two turns and
the permission ask) by `test/fixture-acp-session.test.ts`.

## Tests

```bash
npm test                          # tsc + node --test: fixture replays, argv shapes, the exec help check
DIRIJEN_LIVE_OPENCODE=1 npm test  # also the live ACP session, against a real model (costs tokens)
```

Known difference: the first turn of a session can be slow on a free model. One run took about
4 minutes, a rerun about 16 seconds, and later turns about 3 to 4 seconds. The cause was not
found; it looked like a provider delay.

## Not supported yet

- **Native session import.** `opencode` lists its sessions over ACP (`session/list`), but this
  wrapper does not expose that yet.
- **Harness-side permission memory.** A permission the user grants "always" in the harness is not
  reflected in core's `allow_session` scope.

## Field notes: `opencode` 1.18.35 — the first spec against a real binary

`opencode` was the first spec exercised against the actual binary, and it
falsified four things that looked fine on paper.

### 1. A broad rule swallows a narrow one (the turn end vanished)

`rules` is **first-match-wins**. A catch-all `usage` rule
(`when: (l) => l.type === 'step_finish'`) sat *before* `turn.completed` and **ate
the turn end entirely** — the turn never finished.

**Fix:** ordering is the author's job. `checkRules` in `adapters/common.ts` now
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

**Fix:** the totals ride on `turn.completed.usage` via a nested `set` key
(`"usage.inputTokens" = ".usage.input"`).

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

**Fix:** `runExec` now sets `PWD` to match `cwd`. **Fixture replay could never
catch this — only a live run could.**
