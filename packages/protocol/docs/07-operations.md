# 07 — Operations

What the runtime guarantees, how it stores state, how it kills processes, and what
is honestly not finished.

---

## 1. Running it

Zero build step, zero runtime dependencies. Bun **1.5+**
runs TypeScript directly; `typescript` is a dev dependency used only to
typecheck, and `bun run test` runs the typecheck first.

```bash
bun ../runtime/examples/demo.ts       # the whole loop via @dirijen/runtime, no CLI installed
bun ../runtime/examples/demo.ts --attention      # + the attention round-trip
bun run test                          # this package: tsc (strict) + the protocol's tests
bun run --cwd ../runtime test         # engine tests (representative suites below)
export DIRIJEN_ADAPTERS=@dirijen/adapter-opencode,@dirijen/adapter-agy   # the protocol ships none
bun ../cli/src/cli.ts adapters        # probes the loaded wrappers' harnesses
bun ../cli/src/cli.ts run opencode "hello"  # one turn against a real CLI
bun ../cli/src/cli.ts models agy      # the models a harness offers
```

Representative engine suites (in `packages/runtime/test/`; protocol purity tests live in
`packages/protocol/test/`, process-tree/spec/agnosticism tests in `packages/exec/test/`, and
harness fixture tests in `packages/adapter-*/test/`):

| File | Covers |
|---|---|
| `smoke.test.ts` | end-to-end loop against a fake harness |
| `baseline.test.ts` | baseline protocol operations & lifecycle |
| `features.test.ts` | config options, shell, background tasks, suggestions, fork, compact, rollback |
| `attention.test.ts` | router: idempotency, generation, outcomes, policy integration |
| `prompt-await.test.ts` | `await: false` hands back a running turn; guards still reject |
| `question.test.ts` | decision questions, blocking vs turn-ending |
| `models.test.ts` | listing, selecting, validating, recording |
| `mcp.test.ts` | MCP status discovery (`mcpServers`), adapter metadata, and redaction |
| `permissions.test.ts` | canonical mode catalog and `AdapterInfo.permissions` |
| `policy.test.ts` | matching, restrictiveness, chaining guard |
| `store.test.ts` | persistence, lock, bounded log |
| `history.test.ts` | replay half: `history` vs `subscribe`, backfill joins, `nativeHistory` |
| `session-modules.test.ts` | session helper modules (queue, reducer, models, guards, turn) |
| `ctx-modules.test.ts` | `AdapterCtx` env, fs, process helpers (`packages/platform/test/`) |
| `exit-and-prompt.test.ts` | exit handling & prompt submission guards |
| `boundaries.test.ts` | package dependency DAG and the runtime's boundary rules |
| `public-surface.test.ts` | `@dirijen/protocol` and `@dirijen/protocol/adapter` export invariants |
| `third-party-adapter.test.ts` | an adapter in its own package using `@dirijen/protocol/adapter` |
| `media.test.ts` | tool-event media ingestion, content-addressed refs, inline-binary redaction |
| `views-recall.test.ts` | compiled transcript views/pointers and recall runtime |

---

## 2. Persistence and locking

State lives in `stateDir` (default `<home>/.dirijen`; `DIRIJEN_STATE_DIR` overrides it, resolved against `cwd`).
The runtime persists state in a WAL-mode SQLite database (`<stateDir>/dirijen.db` via `bun:sqlite` and `@dirijen/platform`'s `SqlDriver`):

| Table | Shape |
|---|---|
| `core_sessions` | sessions snapshot |
| `core_attention` | pending attention requests |
| `core_events` | the ordered event log — the source of truth (see [A bounded log](#a-bounded-log)) |

Legacy JSON/NDJSON files (`sessions.json`, `attention.json`, `events.ndjson`) are migrated once on startup by `packages/runtime/src/store-migrate.ts` when initializing a fresh SQLite store. Tool images referenced by events are stored as content-addressed files under `<stateDir>/media` (managed by `@dirijen/platform`'s `MediaStorePort`); events and transcripts persist only `ToolMediaRef` metadata.

Three guarantees:

1. **Transactional SQLite writes (WAL mode).** Updates commit atomically with
   table-prefix ownership (`core_*` for the engine; host clients such as
   `@dirijen/web` share the same `dirijen.db` file with their own table prefixes).
2. **Owner-only permissions.** Files are `0600`, directories `0700`.
3. **One runtime per `stateDir`.** A lock file (`dirijen.lock`, holding the pid
   and the process start identity) enforces it; a second runtime raises
   **`STATE_LOCKED`**. A lock left by a **dead** process, including one whose pid
   has since been reused, is stale and is taken over. Locks held by *this*
   process are tracked in memory, because a pid alone cannot distinguish two
   runtimes in one process.

### A bounded log

Retention is **per session**, so a busy session never evicts another's history:

- `retain` (default **20 000**) bounds each session's rows in `core_events`.
  Events that belong to no session form their own group, and all deleted
  sessions share one more `retain` budget.
- A retention pass runs when a turn completes, and during long turns. It first
  merges runs of `text.delta` / `thinking.delta` events (the merged event keeps
  the first `seq`), then drops the oldest rows beyond `retain`.
- `historyLimit` bounds the in-memory tail per session, and the cross-session
  tail used for backfill. Memory therefore grows with the number of sessions.
- `history({ since })` from inside a range that was compacted before a restart
  starts with `stream.lagged`, telling the client to reload.

### Transcript reconstruction

`messages()` is a projection of the log *in memory*. `history()` replays the
persisted log — runtime and agent items alike, so a client can rebuild the session
state as well as the thread; `project(log)` reproduces the transcript exactly — so a
UI reopens a thread without re-running the harness and the two cannot drift.

---

## 3. Process guarantees (no orphans)

Every harness runs in **its own process group** (`detached`). Stopping a turn
sends `SIGTERM` to the **whole group**, waits a **2 s** grace period, then sends
`SIGKILL`, and **waits for the process to exit**.

- `interrupt(id)`, `sessions.close(id)` and `dirijen.close()` all go through the
  same `stop()`.
- A **process-exit hook** `SIGKILL`s any tree still alive when the runtime exits
  normally or on an uncaught error.
- A host that is `SIGKILL`ed or OOM-killed runs no hook. Each spawn is therefore
  recorded under `<stateDir>/processes`, and the next runtime to take the state
  lock kills the trees whose owner is gone. A record is only acted on when the
  process start identity still matches, so a reused pid is never signalled.
  Windows has no start identity, so nothing is recorded there.
- The CLI and web server shut down gracefully on `SIGINT` and `SIGTERM`, and on
  `SIGHUP` when attached to a terminal (so `nohup` keeps working).
- `dispose()` waits for running turns to finish unwinding before returning.

Why a process *group* matters: the harness is usually a wrapper that spawns its
own children (a shell, a language server). Signalling only the direct child
orphans the grandchildren. `packages/exec/test/process-tree.test.ts` spawns a grandchild
`sleep` and asserts it is **actually dead** afterwards.

---

## 4. The boundary and agnosticism guarantees

Support for a harness lives in **its wrapper package**, and nowhere in the
protocol, platform, runtime, or `@dirijen/exec`. Enforced by
`packages/exec/test/agnostic.test.ts` (walking the TypeScript AST **and**
scanning comments under `packages/protocol/src/`, `packages/runtime/src/`,
`packages/exec/src/`, `packages/coordination/src/`, `packages/acp/src/`,
`packages/harness-kit/src/`, `packages/protocol/test/`, and `packages/runtime/test/`, so `'cla' + 'ude'` and vendor
comments are caught), `packages/protocol/test/purity.test.ts`,
`packages/runtime/test/boundaries.test.ts`, and
`packages/runtime/test/third-party-adapter.test.ts`. Full detail:
[03 §7](./03-adapter-contract.md#7-the-harness-agnosticism-guarantee).

```
harness names in generic code:        (none)
hardcoded CLI flags in generic code:  (none)
```

---

## 5. Compliance footer

Every adapter declares `orchestratorConsumerOAuth`: `allowed`, `discouraged` or
`prohibited`. Core records the footer and exposes it (`AdapterInfo.auth`, surfaced by
`@dirijen/cli` and `@dirijen/web`), but core **does not refuse anything** because of it. Core does not
know whether a prompt is machine-generated. Whether a prompt may be used on a
harness's consumer OAuth is the caller's responsibility.

The agy wrapper declares `prohibited`, because agy refuses machine-generated prompts
on consumer OAuth. A program that drives agy that way is outside what core supports,
and the choice to do so belongs to the caller. The terms background is in the design
PRD `prds/06-terms-and-compliance.md`, which is kept outside this repository.

---

## 6. Testing: fixtures and replay

The design rule is **C9**: *record the harness's real output once, replay it
forever.* Recordings belong to the harness, so they live **with its wrapper**:

| Fixtures | Package | From |
|---|---|---|
| `claude-run`, `claude-thinking`, `claude-multitool`, `claude-control-question`, `claude-transcript.jsonl` | `adapter-claude` | `claude 2.1.332` |
| `opencode-run`, `opencode-read`, `opencode-multistep`, `acp-opencode-session`, `acp-opencode-child-session.ndjson`, `acp-opencode-compact.ndjson`, `acp-opencode-form.ndjson`, `opencode-acp-permission`, `opencode-server-question` | `adapter-opencode` | `opencode 1.18.35` & `2.4.3` |
| `acp-agy-permission`, `acp-agy-question` | `adapter-agy` | `agy 1.5.19` (ACP) |
| `acp-commandcode.ndjson` | `adapter-commandcode` | synthetic neutral fixtures |

Exec fixtures replay through `@dirijen/exec`'s `replayMapLine`, the **same `compileRules` the
live transport uses**, against the **unmodified wrapper spec**, so a fixture is
not a parallel implementation that can drift from the real path. Core's own tests
use only synthetic harnesses.

`@dirijen/cli`'s `dirijen conformance --adapter <module>` runs the offline C1/C8/C11/C19
checks (and reports live and grouped checks as honest `skip`s): [03 §6](./03-adapter-contract.md#6-conformance-dirijencli).

---

## 7. Honest limitations

| Area | Status |
|---|---|
| **Wrappers** | Core ships none. Of the wrapper packages, `agy` (ACP), `opencode` (ACP v2.4.3 & exec), `claude` (long-lived stdio), and `codex` (`codex app-server`) have live/fixture or pure mapping suites in their own packages; only legacy `codexSpec` (`codex exec --json`) is **not fixture-verified**. |
| **ACP transport** (`@dirijen/acp`, outside core) | **Implemented and verified** against `agy 1.5.19` and `opencode 2.4.3`: `initialize` → `session/new` → `session/prompt`, `session/update` notifications, `session/set_mode`, `session/fork`, and `session/request_permission`. Unknown updates become `raw`. |
| **Attention over exec vs long-lived** | Non-structured exec mode declares `structured = false` and resolves via policy / `onNoAnswer`. Long-lived adapters (`agy` ACP, `opencode` ACP, `commandcode` ACP, `claude` stdio control, `codex` app-server, `pi` RPC) declare `structured = true` and ask mid-turn where their harness supports it. |
| **Long-lived sessions** | A wrapper that implements `openSession` keeps one harness process across turns. Core reuses it, reopens with `resume` when needed, and closes it on `close()` or shutdown. `claude` (stream-json), `codex` (app-server), `opencode` (`opencode acp`), `agy` (`agy acp`), `commandcode` (`command-code acp`), and `pi` (`pi --mode rpc`) implement it; `opencodeSpec` and `codexSpec` remain per-turn. |
| **`steer`** | Works through a live session's `steer` where the wrapper supports it (for example `codex` app-server and `pi` RPC); wrappers without `steer` refuse with `INVALID_STATE` and suggest `onBusy: 'queue'`. |
| **One-shot resume** | Session ids from a one-shot run are checked against the store so colliding ids do not adopt an unrelated session. |
| **Model lists** | Cached in memory per adapter; first list after a restart re-runs `models()`. A model change does not affect an already-running turn. |
| **`codexSpec` models** | Legacy `codexSpec` passes any model id unvalidated; `createCodexAppServer()` (`model/list`), `claudeSpec` (`models.known`), `agy`, and `opencode` provide known lists. |
| **Conformance** | `@dirijen/cli` verifies **C1**, **C8**, **C11** and **C19** offline and skips live/grouped checks (`C2–C5, C9` in wrapper fixtures; `C12–C18` group in `packages/runtime/test/attention.test.ts`). |
| **Clients** | [`@dirijen/web`](../../web/README.md) (React + Vite-free Bun.build/Tailwind UI, HTTP/SSE server, and Chromium E2E) builds directly on `@dirijen/protocol` and `@dirijen/exec`. |
| **No server, by design** | Core opens no listeners. `@dirijen/web` owns HTTP/SSE; `@dirijen/cli` owns the CLI. |

### Design-only notes

- **Lineage** (`parentSessionId`) is recorded but unused: it exists so a v2
  orchestrator is *policy*, not a migration.
- **`rules` is first-match-wins**, so a broad rule can shadow a narrow one.
  The loader refuses an unreachable rule at load time, but ordering remains the
  author's responsibility.
