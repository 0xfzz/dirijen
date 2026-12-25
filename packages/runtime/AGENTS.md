# AGENTS.md — `@dirijen/runtime`

Read this before you change anything in this package.

## What this package is

`@dirijen/runtime` is the **execution engine** for the Dirijen Protocol. It runs
the contract defined in `@dirijen/protocol` — sessions, turns, the event stream,
attention, the transcript, persistence, and recall — the same way for any
wrapper. It is harness-agnostic by construction: wrappers arrive as already-built
`AgentAdapter` values, and every concrete harness quirk stays in its wrapper
package (`@dirijen/adapter-*`, `@dirijen/exec`, `@dirijen/acp`).

```
 wrapper (knows ONE harness) ──▶ AgentAdapter value ──▶ @dirijen/runtime ──▶ Dirijen client
                                                            (knows NO harness)   (knows NO harness)
```

## The one rule

> **The runtime never knows any specific harness.**

No harness names, flags, wire formats, version quirks or vendor workarounds go in
`@dirijen/runtime`. That covers code, types, comments, tests and fixtures. If you
need to write `claude`, `codex`, `opencode`, `agy` or any other product name to
make something work, the code belongs in a wrapper package.
`packages/exec/test/agnostic.test.ts` scans `packages/runtime/src/`, `packages/protocol/src/`,
`packages/exec/src/`, `packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`,
and `packages/runtime/test/` — AST identifiers, strings, and comments — and fails if a
harness is named anywhere there. (The guard test's own word list is excluded.)

Docs may name a real harness **only as an illustration**, pointing at its wrapper
package. They must never imply that the runtime supports it.

Registry, not branching: nothing like `if (adapter.id === '…')` anywhere. A new
harness is a new adapter value passed in `adapters`, never a change here.

## What belongs here

| In scope (runtime — the engine) | Out of scope (elsewhere) |
|---|---|
| `createDirijen` / `createDirijenReadOnly` composition root and the `Dirijen` facade | Contract types, constants, branded ids, typed errors — `@dirijen/protocol` |
| Sessions and turns: create, prompt, interrupt, steer, queue, resume, fork, compact, rollback, models/modes/effort/config, native import/history | Any concrete adapter for a real harness (wrapper packages) |
| The ordered event bus (ring-buffered, per-session indexed, lag notices) | Mapping a harness's lines or frames into `AgentEvent`s |
| The 8-state lifecycle FSM, as data (`fsm.ts`) | The CLI flags that implement resume or fork for one harness |
| Attention routing (idempotency, generation guard) and the policy engine | How a given harness asks (control frames, `session/request_permission`, …) |
| Transcript projection (`project`, incremental) of the event log, compiled recall views, and tool-event media ingestion (`ingestToolEvent`) | Harness-specific transcript repair or Markdown export formatting |
| The SQLite **store** (sessions, event log, FTS5 search/recall, locking, migrations), `recall`/`search`, and secret/inline-binary redaction (`redactSecrets`/`createRedactor`, `ingestToolEvent`) | UI, HTTP servers, listeners, CLI/conformance runner (`@dirijen/web`, `@dirijen/cli`, `@dirijen/web-sdk`) |
| Adapter registry/lookup for values passed in by the host | Concrete OS, SQLite, and media-store bindings — `@dirijen/platform` (`createCtx`, SQLite drivers, `MediaStorePort`) and transport toolkits (`@dirijen/harness-kit`, `@dirijen/exec`, `@dirijen/acp`) |

**No HTTP, no UI.** This package opens no listeners and renders nothing. Hosts
(`@dirijen/web`, `@dirijen/cli`, scripts) call `createDirijen(...)` and serve the
returned `Dirijen` value however they like.

**Adapters and context arrive as values.** The runtime registers no adapter of
its own: a client passes already-built `AgentAdapter` instances in
`adapters`. All I/O goes through the injected `AdapterCtx` (spawn, fs, env,
clock, log) — the interface is `@dirijen/protocol`'s, the default implementation
is `@dirijen/platform`'s `createCtx`, and
tests inject a fake. Nothing here spawns a process, reads a file, or opens a
database except through that seam (and the store's injected `SqlDriver`,
defaulting to `createDefaultSqlDriver`).

## Public surface

| Import | Who uses it | Contents |
|---|---|---|
| `@dirijen/runtime` | hosts (CLI, web server, scripts, tests) | `createDirijen`, `createDirijenReadOnly`, `DirijenRuntimeOptions`, `SessionLaunchOverride`, `project`, `redactSecrets`, `REDACTED`, `createRedactor`, `DEFAULT_REDACTION_RULES`, redaction types, `ingestToolEvent`, `mediaIdsFromStreamItem`, view helpers (`compileTranscript`, `buildSessionView`, `resolveCompiledPointer`, `invalidateCompiledViews`), plus convenience re-exports of `@dirijen/platform` and `@dirijen/protocol/prompt-block` |
| `@dirijen/platform` | wrappers, toolkits, hosts | `createCtx`, `SqlDriver`/`SqlDatabase`, `createBunSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`, `MediaStorePort`/`createStateMediaStore`, JSON/git/workspace-fs helpers (zero engine imports) |
| `@dirijen/protocol/prompt-block` (canonical) / `@dirijen/runtime/prompt-block` (compatibility re-export) | browser-safe web-sdk contracts, plugins, coordination | Pure Dirijen prompt-block builder/parser and referenced-context formatter; zero imports, safe to bundle for browser code |

Everything else — `Dirijen`, `Session`, `AgentEvent`, `CONTRACT_VERSION`, the
`AdapterCtx` types, `ToolActivity` — is imported from `@dirijen/protocol` (and
`@dirijen/protocol/adapter` for wrapper authors). Types are a contract, not an
implementation detail: if a change needs a new type, it lands in the protocol
first (see `packages/protocol/AGENTS.md`).

## Architecture rules (enforced by tests)

```
runtime           ─▶ @dirijen/protocol, @dirijen/platform (enforced by test/boundaries.test.ts)
platform          ─▶ @dirijen/protocol                    (isolated OS/SQLite seam)
protocol          ─▶ (nothing)
runtime/src       ─✗─ adapter-* / @dirijen/exec / @dirijen/acp / @dirijen/cli / @dirijen/web
adapter-*/ exec / acp / web-sdk ─✗─ @dirijen/runtime (both dependencies and src/)
```

- **Ports & adapters.** The runtime depends on the `AgentAdapter` and
  `AdapterCtx` ports and never imports a concrete adapter or a concrete OS
  binding beyond the platform defaults it injects.
- **Tagged unions with a `never` default.** A new variant fails the build.
- **Async generators.** `run(): AsyncIterable<AgentEvent>`; no `EventEmitter`
  in `src/`.
- **Table-driven FSM.** Transitions are data, in `src/fsm.ts`.
- **Injected I/O.** Everything goes through `AdapterCtx` (spawn, fs, clock,
  log). Tests use a fake agent (`test/harness/`, plus `test/helpers.ts`), not a
  real CLI and not a mocking library.
- **No build step.** Bun ≥ 1.5.0 runs the `.ts` directly.

If a change doesn't serve one of the four unifications (one contract, one event
stream, one session model, one transcript), it doesn't belong here.

## Commands

```bash
bun run test        # this package: tsc (strict) + bun test test/*.test.ts
bun run demo        # examples/demo.ts — the whole loop, no CLI installed (--attention for the attention round-trip)
bun run bench       # bench/bus.bench.ts + transcript.bench.ts + store.bench.ts + recall.bench.ts
bun run --cwd ../protocol test   # contract/purity tests live in @dirijen/protocol
bun run verify      # from the repo root: check + typecheck + every package's tests
```

## When you change behaviour here

Every wrapper and host runs on this engine, so a change here must keep all of
`packages/*` green: run the root `bun run verify`, not just this package's. If the
change needs a new event, field, or state, that is a contract change — define it
in `@dirijen/protocol` first, bump/consider `CONTRACT_VERSION` there, and only
then implement it here.
