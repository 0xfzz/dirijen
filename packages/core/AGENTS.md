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
something work, the code belongs in a wrapper package. `test/agnostic.test.ts`
fails the build if a harness is named anywhere under `src/`, even in a comment. (The
guard tests' own word lists are the only place core's tests name a harness.)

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
| The transcript as a projection of the event log | Harness-specific transcript repair |
| Persistence, the ordered bus, process-tree guarantees | Harness version pinning and field notes |
| The conformance suite every wrapper must pass | Recorded fixtures from a real harness |
| Harness-neutral authoring helpers (`@dirijen/core/adapter`) | Wrapper packaging and distribution |
| — | UI, HTTP servers, listeners, orchestration (that's the clients) |

**Transports.** Core keeps exactly one builder, the exec one (`defineExecAdapter`,
NDJSON over stdio), because "prints one JSON object per line" is a shape and not a
vendor protocol. **Vendor or standard protocols are wrapper problems.** ACP lives
in `@dirijen/acp`, a toolkit a wrapper may opt into, and core has no ACP types,
capability flags or transport. A private HTTP server, app-server or similar goes
in the wrapper that needs it (or in a toolkit package beside it).

## Public surfaces

| Import | Who uses it | Contents |
|---|---|---|
| `@dirijen/core` | clients | `createDirijen`, sessions, attention, events, transcript, `runOnce` |
| `@dirijen/core/adapter` | wrapper authors | contract types, `defineAdapter`, and a harness-neutral toolkit (`defineExecAdapter`, `replayMapLine`, `createCtx`, readers, errors) |
| `@dirijen/core/contract` | both | Types only, with no logic |

Wrappers live in their **own packages** and import only `@dirijen/core/adapter`.
If a wrapper can't be written with the public surface alone, the surface is
missing something: fix the surface, not the wrapper.

Core registers **no** adapter. A client passes the wrappers it wants:
`createDirijen({ adapterSpecs: [claudeSpec], adapters: [createAgyAdapter()] })`.
The CLI loads them with `--adapter <module>` or `DIRIJEN_ADAPTERS`.

## The packages

| Package | What it is |
|---|---|
| `packages/core` | **the protocol** (this package) |
| `packages/acp` | `@dirijen/acp`: ACP toolkit for wrappers. Not part of the protocol |
| `packages/adapter-claude` | wrapper: Claude Code (exec spec + stdio control channel) |
| `packages/adapter-codex` | wrapper: Codex (exec spec, not fixture-verified) |
| `packages/adapter-opencode` | wrapper: OpenCode (exec spec) |
| `packages/adapter-agy` | wrapper: Antigravity, over `@dirijen/acp` |
| `packages/adapter-example` | wrapper: the minimal hand-written (T2) reference |
| `sample-web-client` | a **client**: installs the four wrappers and serves a chat UI |

A harness's fixtures, field notes and `--help` checks live in **its wrapper's**
package. Core's tests use synthetic harnesses only.

## Architecture rules (enforced by tests)

```
index / runtime ─▶ core/ ─▶ contract/
adapters/       ─▶ contract/            (never core's state)
core/           ─✗─ adapters/           (test/boundaries.test.ts)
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
npm test                  # this package: tsc (strict) + node --test
npm test                  # from the repo root: biome + every package's tests
npm run conformance -- --adapter @dirijen/adapter-claude   # the contract battery
```

## Known gaps

The baseline (G1–G10) is covered at the protocol level. Two things remain
open: `claude`, `codex` (app server), `opencode` (ACP) and `agy` (ACP) implement
`openSession`; the exec specs of `opencode` and `codex` stay one process per turn.
The second tier (background tasks, rename, archive, delete, a session approval scope,
config options, a user shell, suggestions) is in the protocol.

## When you change the contract

Every wrapper depends on `contract/` and `@dirijen/core/adapter`. A change there
must keep all of `packages/*` and `sample-web-client` green, so run the root
`npm test`, not just this package's. Removing or renaming a field is a contract
change: say so in the PR, and consider `CONTRACT_VERSION`.
