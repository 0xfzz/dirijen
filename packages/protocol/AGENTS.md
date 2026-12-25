# AGENTS.md — `@dirijen/protocol`

Read this before you change anything in this package.

## What this package is

`@dirijen/protocol` is the **Dirijen Protocol**: the pure contract that brings
scattered coding-agent harnesses together behind one shape. It is types,
constants, and pure helpers only — it runs nothing.

```
 Claude   ──▶  wrapper ─┐
 Codex    ──▶  wrapper ─┼──▶  Dirijen Protocol  ──▶  clients
 OpenCode ──▶  wrapper ─┘     (@dirijen/protocol)        (desktop apps, IDEs, scripts, …)
   ▲              ▲                  ▲                      ▲
 the CLI    knows ONE harness   knows NO harness     knows NO harness
```

- **Harnesses** (`claude`, `codex`, `opencode`, `agy`, …) are third-party CLIs. We
  don't control them.
- **Wrappers** (adapters) translate one harness into the protocol, each in its own
  package. **A wrapper has to solve its own harness's problems.** If `agy` can be
  driven over ACP, that is the `agy` wrapper's job (it uses `@dirijen/acp`). If
  `claude -p` needs a control channel, that is the `claude` wrapper's job. None of
  that belongs to the protocol.
- **The protocol** (this package) defines the contract that every wrapper
  implements and every client types against: the adapter port, the frozen event
  vocabulary, the session/attention shapes, branded ids, typed errors, and pure
  helpers. It has **zero I/O, zero state, and zero dependencies** — nothing here
  runs a lifecycle, a timer, or a process.
- **The runtime** (`@dirijen/runtime`) is the harness-agnostic engine that
  *executes* that contract — sessions, turns, the ordered bus, the FSM, policy,
  attention routing, transcript projection, persistence, and recall — using
  the concrete OS/SQLite bindings in `@dirijen/platform`.
- **Clients** are products built on the protocol, such as a desktop or web
  app. They depend only on the public API and never learn which
  harness is underneath.

## The one rule

> **The protocol never knows any specific harness.**

No harness names, flags, wire formats, version quirks or vendor workarounds go in
`@dirijen/protocol`. That covers code, types, comments, tests and fixtures. If you need
to write `claude`, `codex`, `opencode`, `agy` or any other product name to make
something work, the code belongs in a wrapper package. `packages/exec/test/agnostic.test.ts` scans `packages/protocol/src/`, `packages/runtime/src/`,
`packages/exec/src/`, `packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`,
and `packages/runtime/test/` — AST identifiers, strings, and comments — and fails if a
harness is named anywhere there. (The guard test's own word list is excluded.)

Docs may name a real harness **only as an illustration**, pointing at its wrapper
package. They must never imply that the protocol supports it.

When a harness can't express something the protocol needs, there are two options:

1. The wrapper handles it, which is the usual answer, or
2. the **protocol grows a harness-neutral concept** that any wrapper could use. Name
   it after what it means (for example "a blocking ask" or "a fork from a native
   id"), never after the harness that prompted it.

## What belongs here

| In scope (protocol — pure contract only) | Out of scope (elsewhere) |
|---|---|
| The adapter contract types: `AgentAdapter`, capabilities, probe and auth *shapes* | Any concrete adapter for a real harness (wrapper or toolkit packages) |
| The frozen `AgentEvent` vocabulary and its version (`CONTRACT_VERSION`) | Mapping a harness's lines or frames into those events |
| Consumer types (`Dirijen`, `Session`, `Turn`, `Message`, …) and the session/attention *shapes* | Running sessions, turns, interrupt, resume or fork — that is `@dirijen/runtime` |
| Attention kinds/outcomes and policy *types* | The attention router and policy engine — `@dirijen/runtime` |
| Constants, branded-id guards (`as*`/`is*`), permission-mode ids, typed errors (`DirijenError` family), `assertNever` | Persistence, the ordered event bus, SQLite, recall, SQLite drivers, and tool-media ingestion/transcode (`@dirijen/runtime`, `@dirijen/platform`) |
| Canonical tool-activity contract (`ToolActivity`, `ToolContent`, `ToolMediaRef`, `TOOL_OPERATIONS`, `mergeToolActivity`) and pure prompt-block builder/parser (`src/prompt-block.ts`, `@dirijen/protocol/prompt-block`) | Harness-specific tool-name/payload normalization (`@dirijen/harness-kit` + wrappers), media bytes/transcoding/store (`@dirijen/platform`), and actual prompt decoration (`@dirijen/runtime`) |
| Pure helpers: `defineAdapter`, `normalizeLaunchEnv`, `withLaunchEnv`, `withSyncedPwd`, `mergeMcpStatus`, `toAttentionOptionKind`, `isCommandName`, `validCommands`, `toDirijenEvent` | The `AdapterCtx` *implementation* (`createCtx`), `SqlDriver` port, SQLite drivers, and media store — `@dirijen/platform` |
| The `AdapterCtx` *interface* and single canonical `FileSystem` port (`src/contract/fs.ts`) used for injection | Shared adapter utilities (`@dirijen/harness-kit`), transport builders (`@dirijen/exec`, `@dirijen/acp`), and wrapper packaging |
| — | UI, HTTP servers, listeners, CLI/conformance runner, orchestration (`@dirijen/web`, `@dirijen/cli`) |

**Transports.** The protocol keeps **zero** transport builders. NDJSON-over-stdio (`defineExecAdapter`,
`runExec`, `replayMapLine`, field readers) lives in `@dirijen/exec`, and ACP lives in
`@dirijen/acp` — wrapper-side toolkits a wrapper may opt into. A private HTTP server,
app-server, or custom transport goes in the wrapper that needs it (or in a toolkit package
beside it).

**Engine vs. contract.** `createDirijen`, `createDirijenReadOnly`, `project`,
`redactSecrets`/`REDACTED`, `ingestToolEvent`/`mediaIdsFromStreamItem`, and compiled-view helpers
live in `@dirijen/runtime`; `createCtx`, the SQLite drivers (`createBunSqliteDriver`,
`createDefaultSqlDriver`, `openSqlDatabase`, `SqlDriver`), and the content-addressed media store
(`createStateMediaStore`, `MediaStorePort`) live in `@dirijen/platform` (and OS/SQLite helpers are
re-exported from `@dirijen/runtime` for host convenience), not here.
If importing `@dirijen/protocol` gives you behaviour, something has leaked in — see
`test/purity.test.ts`.

## Public surfaces

| Import | Who uses it | Contents |
|---|---|---|
| `@dirijen/protocol` | consumers (clients, plugins, hosts) | `Dirijen`, `DirijenReadOnly`, `Session`, `Turn`, `Message`, `AgentEvent`, `AttentionRequest`, `ToolActivity`/`ToolContent`/`ToolMediaRef`, `FileSystem`/`FileStat`/`FileHandlePort`, `withSyncedPwd`, `FetchLike`, …; `CONTRACT_VERSION`, `AGENT_EVENT_TYPES`, `AGENT_ID_EVENT_TYPES`, `ATTENTION_KINDS`, `ON_NO_ANSWER_VALUES`, `PERMISSION_MODE_IDS`, `TOOL_OPERATIONS`; branded-id guards, typed errors, and pure helpers (`isCommandName`, `mergeMcpStatus`, `toAttentionOptionKind`, `toDirijenEvent`, `mergeToolActivity`, `isRecord`, `parseJson`, `escapeRegex`, `fnv1a32`/`fnv1a32Hex`, `carriesAgentId`/`isAgentIdEventType`) |
| `@dirijen/protocol/adapter` | wrapper authors | `defineAdapter` (+ `AdapterDefinition`, `normalizeLaunchEnv`, `withLaunchEnv`, `AdapterLaunchOptions`), `withSyncedPwd`, the adapter contract types, the `AdapterCtx` interface + `FileSystem` port, `FetchLike`, typed errors (`DirijenError`, `AdapterInvalidError`, `ModelError`), `PERMISSION_MODE_IDS`, canonical pure helpers, `OnNoAnswer`/`ON_NO_ANSWER_VALUES` |
| `@dirijen/protocol/prompt-block` | browser-safe consumers (web-sdk contracts, plugins, coordination) | Pure Dirijen prompt-block builder/parser and referenced-context formatter; zero imports |

The old `./contract` subpath is gone, and consumers never need a deep import. (Shared helpers
like `get`/`str`/`num` live in `@dirijen/harness-kit`; exec spec helpers like
`defineExecAdapter`, `replayMapLine` live in `@dirijen/exec`; `runOnce` and conformance checks
live in `@dirijen/cli`; `createCtx`, SQLite drivers, and media store live in `@dirijen/platform`.)

The protocol registers **no** adapter and runs **no** runtime. A host passes
already-built `AgentAdapter` instances to the runtime:
`createDirijen({ adapters: [defineExecAdapter(claudeSpec), createAgyAdapter()] })`
(imported from `@dirijen/runtime`).
The `@dirijen/cli` binary loads them with `--adapter <module>` or `DIRIJEN_ADAPTERS`.

## The packages

| Package | What it is |
|---|---|
| `packages/protocol` | **the protocol** (this package): the pure contract, zero deps, zero I/O |
| `packages/platform` | `@dirijen/platform`: concrete `createCtx` + `SqlDriver` + SQLite driver (`bun:sqlite`) + media store |
| `packages/harness-kit` | `@dirijen/harness-kit`: transport-neutral helpers, `BaseSpec` types, and canonical tool normalizer for wrappers and toolkits |
| `packages/runtime` | `@dirijen/runtime`: the harness-agnostic engine (sessions, bus, FSM, policy, attention, transcript, media ingestion, store, recall) |
| `packages/coordination` | `@dirijen/coordination`: composable multi-agent coordination primitives (participant, mailbox, journal, broker, authority, workspace, watch, attention bridge, catalog) |
| `packages/exec` | `@dirijen/exec`: exec/NDJSON wrapper builder (`defineExecAdapter`) and shared adapter helpers |
| `packages/acp` | `@dirijen/acp`: ACP toolkit for wrappers. Not part of the protocol |
| `packages/cli` | `@dirijen/cli`: CLI client (`dirijen`), `runOnce`, and conformance runner |
| `packages/web` | `@dirijen/web`: HTTP + SSE server and React chat UI over the runtime |
| `packages/web-sdk` | `@dirijen/web-sdk`: web plugin/UI SDK; depends on the protocol types |
| `packages/adapter-claude` | wrapper: Claude Code (exec spec + stdio control channel, long-lived sessions) |
| `packages/adapter-codex` | wrapper: Codex (`codex app-server` + one-shot `codex exec` spec) |
| `packages/adapter-opencode` | wrapper: OpenCode (`opencode acp` + one-shot `opencode run` exec spec) |
| `packages/adapter-agy` | wrapper: Antigravity, over `@dirijen/acp` |
| `packages/adapter-pi` | wrapper: Pi (`pi --mode rpc` JSONL RPC) |
| `packages/adapter-commandcode` | wrapper: Command Code (`command-code acp`) over `@dirijen/acp` |
| `packages/adapter-example` | wrapper: the minimal hand-written (T2) reference |

A harness's fixtures, field notes and `--help` checks live in **its wrapper's**
package. This package's tests use synthetic values only; engine tests against a
fake harness live in `packages/runtime/test/`.

## Architecture rules (enforced by tests)

```
protocol/src ─✗─ node:*, bun:*, any package import, timers / fetch / process / Bun / globalThis
protocol/src ─✗─ stateful classes (except the DirijenError family in errors.ts)
protocol     ─▶ (nothing)                       ← tsc -p tsconfig.src.json with "types": []
wrappers     ─▶ @dirijen/protocol/adapter       (contract types + defineAdapter + AdapterCtx types; @dirijen/platform if spawning/SQLite)
runtime      ─▶ @dirijen/protocol, @dirijen/platform
protocol     ─✗─ wrappers / toolkits / runtime  (test/purity.test.ts)
```

- **Purity is proven, not promised.** `src/` typechecks under
  `tsconfig.src.json` with `"types": []` and `lib: ["ES2026", "DOM"]` — no Node or
  Bun globals are even visible. `test/purity.test.ts` additionally scans every
  `src/` file for non-relative imports, side-effect globals
  (`setTimeout`/`setInterval`/`fetch(`/`process.`/`Bun.`/`globalThis.`), stateful
  classes outside `errors.ts`, `EventEmitter`, and `any` in `contract/`, and
  enforces a line ceiling so runtime logic cannot creep back in.
- **Ports & adapters.** `contract/adapter.ts` defines the port and never imports an
  adapter. The `AdapterCtx` port is likewise defined here (`contract/ctx.ts`) and
  implemented in `@dirijen/platform` (or faked in tests).
- **Registry, not branching.** Nothing like `if (adapter.id === '…')` anywhere in
  the contract — and no adapter at all, since there is no execution here.
- **Tagged unions with a `never` default.** A new variant fails the build.
- **Async generators are a contract shape.** `run(): AsyncIterable<AgentEvent>`;
  no `EventEmitter` in `contract/`.
- **No runtime dependencies, no build step.** Bun ≥ 1.5.0 runs the `.ts`
  directly; this package has no `dependencies` at all.

If a change doesn't serve one of the four unifications (one contract, one event
stream, one session model, one transcript), it doesn't belong here. If it needs
to *run* anything, it belongs in `@dirijen/runtime`, with types here.

## Commands

```bash
bun run test                                                # this package: tsc (strict) + bun test test/*.test.ts
bun run --cwd ../runtime test                               # engine tests (sessions, store, bus, …) live in @dirijen/runtime
bun run verify                                              # from the repo root: check + typecheck + every package's tests
bun --cwd ../cli run conformance -- --adapter @dirijen/adapter-claude   # contract battery in @dirijen/cli
```

## Known gaps

The *semantics* (long-lived sessions; the second tier — `compact`, `rollback`,
`setConfig`, `shell`, `stopTask`, `delete`, `allow_session`, `suggestions`,
`nativeHistory`, `listNative`) are defined as contract types here and implemented
by `@dirijen/runtime` together with each wrapper; some exec specs remain one
process per turn. UI-only concepts like session rename and archive live in client
packages (`@dirijen/web`), not in the protocol or the runtime.

## When you change the contract

Every wrapper depends on `contract/` and `@dirijen/protocol/adapter`. A change there
must keep all of `packages/*` green, so run the root
`bun run verify`, not just this package's. Removing or renaming a field is a contract
change: say so in the PR, and consider `CONTRACT_VERSION`.
