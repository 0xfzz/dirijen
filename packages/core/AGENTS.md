# AGENTS.md — `@dirijen/core`

Read this before you change anything in this package.

## What this package is

`@dirijen/core` is the **Dirijen Protocol**. It is the agreed contract that brings
scattered coding-agent harnesses together behind one lifecycle. It is a
**translator and a lifecycle**, not a harness integration.

```
 Claude   ──▶  wrapper ─┐
 Codex    ──▶  wrapper ─┼──▶  Dirijen Protocol  ──▶  clients
 OpenCode ──▶  wrapper ─┘     (@dirijen/core)        (desktop apps, IDEs, scripts, …)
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
  implements. It runs the lifecycle (sessions, turns, the event stream, attention,
  the transcript, persistence) the same way for any wrapper.
- **Clients** are products built on the protocol, such as a desktop or web
  app. They depend only on the public API and never learn which
  harness is underneath.

## The one rule

> **Core never knows any specific harness.**

No harness names, flags, wire formats, version quirks or vendor workarounds go in
`@dirijen/core`. That covers code, types, comments, tests and fixtures. If you need
to write `claude`, `codex`, `opencode`, `agy` or any other product name to make
something work, the code belongs in a wrapper package. `packages/exec/test/agnostic.test.ts`
scans both `packages/exec/src/` and `packages/core/src/` (AST identifiers, strings, and
comments) and fails if a harness is named anywhere there. (The guard test's own word
list is excluded.)

Docs may name a real harness **only as an illustration**, pointing at its wrapper
package. They must never imply that core supports it.

When a harness can't express something the protocol needs, there are two options:

1. The wrapper handles it, which is the usual answer, or
2. the **protocol grows a harness-neutral concept** that any wrapper could use. Name
   it after what it means (for example "a blocking ask" or "a fork from a native
   id"), never after the harness that prompted it.

## What belongs here

| In scope (protocol) | Out of scope (wrapper or client) |
|---|---|
| The adapter contract: `AgentAdapter`, capabilities, probe and auth *shapes* | Any concrete adapter for a real harness |
| The frozen `AgentEvent` vocabulary and its version | Mapping a harness's lines or frames into those events |
| The session lifecycle FSM, turns, interrupt, resume and fork *semantics* | The CLI flags that implement resume or fork for one harness |
| Attention: one request type, the kinds, the outcomes, the policy engine | How a given harness asks (control frames, `session/request_permission`, …) |
| The transcript as a projection of the event log | Harness-specific transcript repair or Markdown export formatting |
| Persistence, the ordered bus | Harness version pinning, child-process spawning toolkits, and field notes |
| Contract types and pure `defineAdapter` authoring helpers (`@dirijen/core/adapter`) | Exec/NDJSON/ACP transport builders (`@dirijen/exec`, `@dirijen/acp`) and wrapper packaging |
| — | UI, HTTP servers, listeners, CLI/conformance runner, orchestration (`@dirijen/web`, `@dirijen/cli`) |

**Transports.** Core keeps **zero** transport builders. NDJSON-over-stdio (`defineExecAdapter`,
`runExec`, `replayMapLine`, field readers) lives in `@dirijen/exec`, and ACP lives in
`@dirijen/acp` — wrapper-side toolkits a wrapper may opt into. A private HTTP server,
app-server, or custom transport goes in the wrapper that needs it (or in a toolkit package
beside it).

## Public surfaces

| Import | Who uses it | Contents |
|---|---|---|
| `@dirijen/core` | clients | `createDirijen`, sessions, attention, policy, events, adapters, `project`, `CONTRACT_VERSION`, `AGENT_EVENT_TYPES`, `ATTENTION_KINDS`, `PERMISSION_MODE_IDS` |
| `@dirijen/core/adapter` | wrapper authors | contract types, `defineAdapter`, `createCtx`, typed errors, `PERMISSION_MODE_IDS` |
| `@dirijen/core/contract` | both | Types only, with no logic |

(Transport helpers like `defineExecAdapter`, `replayMapLine`, `get`/`str`/`num` live in
`@dirijen/exec`; `runOnce` and conformance checks live in `@dirijen/cli`.)

Core registers **no** adapter. A client passes already-built `AgentAdapter` instances:
`createDirijen({ adapters: [defineExecAdapter(claudeSpec), createAgyAdapter()] })`.
The `@dirijen/cli` binary loads them with `--adapter <module>` or `DIRIJEN_ADAPTERS`.

## The packages

| Package | What it is |
|---|---|
| `packages/core` | **the protocol** (this package) |
| `packages/exec` | `@dirijen/exec`: exec/NDJSON wrapper builder (`defineExecAdapter`) and shared adapter helpers |
| `packages/acp` | `@dirijen/acp`: ACP toolkit for wrappers. Not part of the protocol |
| `packages/cli` | `@dirijen/cli`: CLI client (`dirijen`), `runOnce`, and conformance runner |
| `packages/web` | `@dirijen/web`: HTTP + SSE server and React chat UI over core |
| `packages/adapter-claude` | wrapper: Claude Code (exec spec + stdio control channel, long-lived sessions) |
| `packages/adapter-codex` | wrapper: Codex (`codex app-server` + one-shot `codex exec` spec) |
| `packages/adapter-opencode` | wrapper: OpenCode (`opencode acp` + one-shot `opencode run` exec spec) |
| `packages/adapter-agy` | wrapper: Antigravity, over `@dirijen/acp` |
| `packages/adapter-example` | wrapper: the minimal hand-written (T2) reference |
| `sample-web-client` | minimal vanilla-JS reference client over core |

A harness's fixtures, field notes and `--help` checks live in **its wrapper's**
package. Core's tests use synthetic harnesses only.

## Architecture rules (enforced by tests)

```
index / facade / runtime ─▶ core/ ─▶ contract/
wrappers                 ─▶ @dirijen/core/adapter  (contract/ + defineAdapter + createCtx)
core/                    ─✗─ wrappers / toolkits   (test/boundaries.test.ts)
```

- **Ports & adapters.** `core/` defines the port and never imports an adapter.
- **Registry, not branching.** Nothing like `if (adapter.id === '…')` anywhere.
- **Tagged unions with a `never` default.** A new variant fails the build.
- **Async generators.** `run(): AsyncIterable<AgentEvent>`; no `EventEmitter` in
  `core/`.
- **Table-driven FSM.** Transitions are data, in `core/fsm.ts`.
- **Injected I/O.** Everything goes through `CoreCtx` (spawn, fs, clock, log).
  Tests use a fake agent (`test/harness/`), not a real CLI and not a mocking
  library.
- **No runtime dependencies, no build step.** Node ≥ 22.18 runs the `.ts`
  directly.

If a change doesn't serve one of the four unifications (one contract, one event
stream, one session model, one transcript), it doesn't belong here.

## Commands

```bash
npm test                                                  # this package: tsc (strict) + node --test
npm test                                                  # from the repo root: biome + every package's tests
npm --prefix ../cli run conformance -- --adapter @dirijen/adapter-claude   # contract battery in @dirijen/cli
```

## Known gaps

Long-lived sessions (`claude`, `codex` app server, `opencode` ACP, and `agy` ACP) and
the second tier (`compact`, `rollback`, `setConfig`, `shell`, `stopTask`, `delete`,
`allow_session`, `suggestions`, `nativeHistory`, `listNative`) are in the protocol;
`opencode` (`opencodeSpec`) and `codex` (`codexSpec`) exec specs remain one process per
turn. UI-only concepts like session rename and archive live in client packages
(`@dirijen/web`, `sample-web-client`), not in core.

## When you change the contract

Every wrapper depends on `contract/` and `@dirijen/core/adapter`. A change there
must keep all of `packages/*` and `sample-web-client` green, so run the root
`npm test`, not just this package's. Removing or renaming a field is a contract
change: say so in the PR, and consider `CONTRACT_VERSION`.
