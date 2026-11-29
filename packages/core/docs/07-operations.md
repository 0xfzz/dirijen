# 07 — Operations

What the runtime guarantees, how it stores state, how it kills processes, and what
is honestly not finished.

---

## 1. Running it

Zero build step, zero runtime dependencies. Node **22.18+** strips the types
itself; `typescript` is a dev dependency used only to typecheck, and `npm test`
runs the typecheck first.

```bash
node examples/demo.ts                 # the whole loop, no CLI installed
node examples/demo.ts --attention     # + the attention round-trip
npm test                              # tsc (strict) + the protocol's tests
export DIRIJEN_ADAPTERS=@dirijen/adapter-opencode,@dirijen/adapter-agy   # core ships none
node src/cli.ts adapters              # probes the loaded wrappers' harnesses
node src/cli.ts run opencode "hello"  # one turn against a real CLI
node src/cli.ts models agy            # the models a harness offers
```

Test layout (21 files, 148 tests):

| File | Tests | Covers |
|---|---|---|
| `smoke.test.ts` | 7 | the end-to-end loop against a fake harness |
| `data.test.ts` | 16 | TypeScript, predicates, question/model compilation |
| `agnostic.test.ts` | 6 | a foreign harness in the spec; the AST guard |
| `boundaries.test.ts` | 9 | `core/` ↛ `adapters/`; no harness vocabulary in `transport/` |
| `attention.test.ts` | 11 | the router: idempotency, generation, outcomes |
| `prompt-await.test.ts` | 6 | `await: false` hands back a running turn; guards still reject |
| `question.test.ts` | 5 | decision questions, blocking vs turn-ending |
| `models.test.ts` | 11 | listing, selecting, validating, recording |
| `permissions.test.ts` | 7 | the mode catalog, and `AdapterInfo.permissions` |
| `policy.test.ts` | 14 | matching, restrictiveness, the chaining guard |
| `store.test.ts` | 5 | persistence, the lock, the log |
| `history.test.ts` | 7 | the replay half: `history` vs `subscribe`, backfill joins |
| `process-tree.test.ts` | 3 | grandchildren actually die |
| `third-party-adapter.test.ts` | 2 | an adapter in its own package |
| `fixture-*.test.ts` | 16 | eight real recordings replayed |

---

## 2. Persistence and locking

State lives in `stateDir` (default `~/.config/dirijen`). It is **not a database**:
no multi-writer, no query.

| Store | Shape |
|---|---|
| `sessions.json` | a JSON snapshot of all sessions |
| `workspaces.json` | a JSON snapshot of workspaces |
| `attention.json` | a JSON snapshot of pending requests |
| `events.ndjson` | the **append-only** event log — the source of truth |

Three guarantees:

1. **Atomic writes.** Every snapshot is written to a unique temp file, `fsync`ed,
   then `rename`d over the target. Two writes of one file in the same millisecond
   get different temp names (uniqueness is per-call, not per-millisecond), and
   overlapping flushes are **serialised** so an older snapshot can never land on
   disk after a newer one.
2. **Owner-only permissions.** Files are `0600`, directories `0700`.
3. **One runtime per `stateDir`.** A lock file (`dirijen.lock`, holding the pid)
   enforces it; a second runtime raises **`STATE_LOCKED`**. A lock left by a
   **dead** pid is stale and is taken over. Locks held by *this* process are
   tracked in memory, because a pid alone cannot distinguish two runtimes in one
   process.

### A bounded log

The log is **streamed** at startup rather than read whole, and only the newest
**20 000** items are kept in memory. Once the file passes **64 MiB** it is
compacted. This is what keeps a long-lived runtime from growing without bound.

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
- A **process-exit hook** `SIGKILL`s any tree still alive, so even a hard crash of
  the runtime does not leave a harness running.
- `dispose()` waits for running turns to finish unwinding before returning.

Why a process *group* matters: the harness is usually a wrapper that spawns its
own children (a shell, a language server). Signalling only the direct child
orphans the grandchildren. `test/process-tree.test.ts` spawns a grandchild `sleep`
and asserts it is **actually dead** afterwards.

---

## 4. The boundary and agnosticism guarantees

Support for a harness lives in exactly two places — **its TypeScript spec** or **a TS
adapter** — and nowhere else. Enforced by `agnostic.test.ts` (including an AST
walk, so `'cla' + 'ude'` is caught, while comments are allowed),
`boundaries.test.ts`, and `third-party-adapter.test.ts`. Full detail:
[03 §7](./03-adapter-contract.md#7-the-harness-agnosticism-guarantee).

```
harness names in generic code:        (none)
hardcoded CLI flags in generic code:  (none)
```

---

## 5. Compliance footer

Every adapter declares `orchestratorConsumerOAuth`: `allowed`, `discouraged` or
`prohibited`. Core records the footer and shows it (`adapters` info, and the sample
client's UI), but core **does not refuse anything** because of it. Core does not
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
| `claude-run`, `claude-thinking`, `claude-multitool`, `claude-control-question` | `adapter-claude` | `claude 2.1.332` |
| `opencode-run`, `opencode-read`, `opencode-multistep` | `adapter-opencode` | `opencode 1.18.35` |
| `acp-agy-permission`, `acp-agy-question` | `adapter-agy` | `agy 1.5.19` (ACP) |

Exec fixtures replay through core's `replayMapLine`, the **same `compileRules` the
live transport uses**, against the **unmodified wrapper spec**, so a fixture is
not a parallel implementation that can drift from the real path. Core's own tests
use only synthetic harnesses.

`dirijen conformance <adapter>` runs the C1–C18 battery against any adapter. Checks
that need a live harness report an honest `skip`, never a silent pass — *a green
tick that never ran is worse than an honest gap.* Full list:
[03 §6](./03-adapter-contract.md#6-conformance-c1c18).

---

## 7. Honest limitations

| Area | Status |
|---|---|
| **Wrappers** | Core ships none. Of the wrapper packages, `agy` (ACP, and the only one that can **ask**), `opencode` and `claude` are **verified end-to-end against the real CLIs**: live runs, resume across process restarts, and fixtures replayed in CI. `opencode 1.18.35` / `deepseek-v4.1-flash-free`; `claude 2.1.332` / `claude-opus-5-5`. `codex` and `agy`'s exec mode use real flags and event shapes from the design PRD `prds/02-cli-interfaces.md` (kept outside this repository) but are **not fixture-verified**. |
| **ACP transport** (`@dirijen/acp`, outside core) | **Implemented and verified** against `agy acp` 1.5.19: `initialize` → `session/new` → `session/prompt`, `session/update` notifications, and the bidirectional `session/request_permission` channel. Unknown updates become `raw`. |
| **Attention over exec** | exec mode has no ask channel, so `claude` / `codex` / `opencode` declare `structured = false` and are pre-authorised or denied. **Over ACP it works for real** — `agy` declares `structured = true` and a verified live run shows ask → `blocked` → answer → command runs → `end_turn`. |
| **Long-lived sessions** | A wrapper that implements `openSession` keeps one harness process across turns. Core reuses it, reopens it with `resume` when a model or mode change cannot be applied in place, and closes it on `close()` or shutdown. A wrapper that implements only `run` gets a process per turn, as before. `claude` (stream-json), `codex` (app server), `opencode` (`opencode acp`) and `agy` (`agy acp`) implement it. The exec spec of `opencode` and `codex` stays per-turn. |
| **`steer`** | Works through a live session's `steer`. A per-turn wrapper cannot steer, and `steer()` says so. |
| **One-shot resume** | Session ids from a one-shot run are checked against the store; `dirijen run` no longer silently continues a stranger's conversation. |
| **Model lists** | The first list after a restart re-runs the harness command (`opencode models` ≈ 2 s); nothing is persisted. A model change does not affect an already-running turn. |
| **`claude` / `codex` models** | Selectable, but **not validated** — their CLIs have no listing command, so any id is passed through. |
| **Conformance** | **C1** and **C8** pass offline; **C11** passes offline for a structured adapter and is an honest `skip` otherwise. **C6** is enforced at spec load (reported as a `skip`). **C9** is real for `claude`, `opencode` and `agy` (fixtures). **C7** is checked at spec load. **C2–C5, C10** are honest `skip`s pending a live run. **C12–C17** are covered by `test/attention.test.ts`. **C18** is the one real gap: `core/status-osc.ts` ships but nothing checks its output. |
| **Clients** | `sample-web-client/` is the only client so far. A full client (production-scale: many sessions, reconnects, long streams) has not exercised the API yet, and that is where the remaining gaps will surface. |
| **No server, by design** | Core opens no listeners. `@dirijen/web` owns HTTP/SSE; a hand-rolled one is ~200 lines over [interface B](./02-api.md). |

### Design-only notes

- **Lineage** (`parentSessionId`) is recorded but unused: it exists so a v2
  orchestrator is *policy*, not a migration.
- **`rules` is first-match-wins**, so a broad rule can shadow a narrow one.
  The loader refuses an unreachable rule at load time, but ordering remains the
  author's responsibility.
