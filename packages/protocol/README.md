# @dirijen/protocol

> **The Dirijen Protocol.** One contract, one event stream, one session model,
> one transcript, whatever harness is underneath. The protocol knows no harness;
> wrappers do.

```
 Claude   ──▶  wrapper ─┐
 Codex    ──▶  wrapper ─┼──▶  Dirijen Protocol  ──▶  clients
 OpenCode ──▶  wrapper ─┘     (@dirijen/protocol)        (desktop apps, IDEs, scripts, …)
```

`@dirijen/protocol` is the agreed contract that unifies scattered coding-agent
harnesses. It is the **pure contract**: types, constants, branded-id guards, typed
errors, and pure helpers — zero I/O, zero state, zero dependencies. The
**lifecycle** it describes (sessions, turns, the event stream, attention, the
transcript, persistence, and the OS/SQLite bindings `createCtx` / SQLite
drivers) is executed by `@dirijen/runtime`.
Clients such as a desktop or web app are built on top of it. It ships **no
harness**. Each harness is translated by a **wrapper** in its own package, and
that wrapper deals with its own harness's quirks. Read
[AGENTS.md](./AGENTS.md) for the boundary.

It is a **library**. No HTTP server, no UI, no listeners, no runtime behaviour at
all — `src/` typechecks with `"types": []`.

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';
import { createAgyAdapter } from '@dirijen/adapter-agy';

const dirijen = await createDirijen({
  adapters: [createClaudeAdapter(), createAgyAdapter()],
});
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

## The packages

| Package | Role |
|---|---|
| **`@dirijen/protocol`** | the protocol: the pure contract — types, constants, errors, pure helpers; zero deps, zero I/O |
| `@dirijen/platform` | concrete `createCtx`, `SqlDriver`, and runtime-portable SQLite drivers, plus content-addressed media store |
| `@dirijen/harness-kit` | shared helper utilities, `BaseSpec` types, transports, and canonical tool-activity normalizer for wrappers and toolkits |
| `@dirijen/runtime` | the harness-agnostic engine (`createDirijen`, sessions, FSM, bus, attention, policy, transcript, media ingestion, store, recall) |
| `@dirijen/coordination` | composable multi-agent coordination primitives |
| `@dirijen/exec` | wrapper-side toolkit and `defineExecAdapter` builder for stdio/NDJSON CLIs |
| `@dirijen/acp` | wrapper-side toolkit for harnesses that speak ACP. **Not** part of the protocol |
| `@dirijen/cli` | CLI client (`dirijen`), `runOnce`, and contract conformance runner |
| `@dirijen/web` | web chat UI (`dirijen-web`), HTTP + SSE server, and React app |
| `@dirijen/web-sdk` | shared contracts, Display IR, UI kit, and plugin SDK for `@dirijen/web` |
| `@dirijen/plugin-annotation` | optional plugin-side image-annotation toolkit (geometry, editor, prompt serialization) |
| `@dirijen/adapter-claude` | wraps Claude Code (exec spec + stdio control channel) |
| `@dirijen/adapter-codex` | wraps Codex (`codex app-server` and one-shot `codex exec`) |
| `@dirijen/adapter-opencode` | wraps OpenCode (`opencode acp` and one-shot `opencode run`) |
| `@dirijen/adapter-agy` | wraps Antigravity over ACP |
| `@dirijen/adapter-pi` | wraps Pi (`pi --mode rpc`) over JSONL RPC |
| `@dirijen/adapter-commandcode` | wraps Command Code (`command-code acp`) over ACP |
| `@dirijen/adapter-example` | a minimal hand-written wrapper (T2) |

## The idea

Each coding-agent CLI reinvents the same dozen things: a session id, a stream of
events, a transcript, a way to ask a human, a resume flag, a model flag, an auth
story.

The differences between them are **vocabulary**, not capability. The protocol
owns the vocabulary, and wrappers translate into it. That gives four unifications, and
nothing else:

| # | Unified | Why it must be the protocol's |
|---|---|---|
| 1 | **One contract** | adding a harness is a new wrapper, never a change here |
| 2 | **One event stream** | one ordered, replayable `AsyncIterable` of frozen events |
| 3 | **One session model** | one state machine with one set of legal operations |
| 4 | **One transcript** | a *projection* of the log, so a client reopens a thread without re-running the harness |

If a proposed feature does not serve one of these four, it belongs in a wrapper
or a client.

## Three ways to write a wrapper

| Tier | Mechanism | Example |
|---|---|---|
| **T0** | the harness speaks a standard protocol, so reuse a wrapper-side toolkit | `@dirijen/acp` → `adapter-agy`, `adapter-opencode`, `adapter-commandcode` |
| **T1** | an **exec spec**: a plain object with functions, built by `@dirijen/exec` (`defineExecAdapter`) | `adapter-claude`, `adapter-codex` (`codexSpec`), `adapter-opencode` (`opencodeSpec`) |
| **T2** | a **hand-written adapter** (`defineAdapter`) | `adapter-example` |

The protocol exposes only `@dirijen/protocol/adapter` to wrapper authors (with
`@dirijen/harness-kit`, `@dirijen/exec`, `@dirijen/acp`, and `@dirijen/platform` sitting alongside as
optional toolkits/bindings). Everything specific to a harness lives in its
wrapper and nowhere else, and tests enforce that.

## The five patterns

| Pattern | Where |
|---|---|
| **Ports & Adapters** | `src/contract/adapter.ts` defines `AgentAdapter`; the protocol never imports a wrapper. |
| **Strategy + Registry** | `packages/runtime/src/registry.ts`. No `if (adapter.id === ...)` anywhere in the protocol or runtime. |
| **Tagged unions** | every cross-boundary value; a `never` default fails the build. |
| **Async generators** | `run(opts): AsyncIterable<AgentEvent>`. `EventEmitter` is banned in `contract/`. |
| **Table-driven FSM** | `packages/runtime/src/fsm.ts` — transitions are data; illegal ones throw in dev. |

Two habits matter just as much. **Data over code**: supporting a harness is a
wrapper, not a PR to the protocol. **Capabilities injected, not imported**: all I/O
goes through the `AdapterCtx` interface defined here (implemented by
`@dirijen/platform`'s `createCtx`), including one canonical `FileSystem` port
(`src/contract/fs.ts`) and an optional injectable `fetch`, so tests run the real
runtime code with a fake harness and a temp dir, with no mocking library.
`withSyncedPwd(env, cwd)` is the shared pure helper that aligns child `PWD` when a
command is spawned with a non-empty `cwd`.

## Three things worth knowing

**The transcript is a projection, not a second source of truth.** `messages()`
folds the event log into `Message[]`, and `project(log)` reproduces it exactly, so
the two cannot drift.

**Attention has one event and one operation, not seven methods.** One
`AttentionRequest` (7 kinds), one `answer()` (8 outcomes).

**`interactive` is the honest switch.** `interactive: false` (the default) means
*nobody is reading*, so unanswered attention resolves at once instead of hanging.
A client with a UI sets `true` and waits for a human.

**Tool activity is normalized once; media is transient.** `tool.call` / `tool.result`
events carry canonical `activity?: ToolActivity` (`operation`, `label`, `subject`,
`input`, `facts`, `changes`, `content`, `error`, `nativeName`), attached by wrappers
through `@dirijen/harness-kit` / `@dirijen/exec` / `@dirijen/acp` and finalized by
`@dirijen/runtime` (`finalizeToolBlockActivity`, `foldDiffIntoToolBlock`).
`ToolContent` supports declarative pure-JSON blocks (`text`, `markdown`, `code`,
`checklist`, `table`, `diff`, `media`) rendered consistently across web, CLI, and
Markdown export. Inline tool images are converted by the runtime into
content-addressed `ToolMediaRef`s under `<stateDir>/media`; persisted events,
transcripts, snapshots, and exports never contain inline base64.

## Run it

Zero build step, zero dependencies. Bun 1.5+ runs TypeScript directly.

```bash
bun ../runtime/examples/demo.ts       # the whole loop via @dirijen/runtime, no CLI installed
bun ../runtime/examples/demo.ts --attention      # + the attention round-trip
bun run test                          # this package: tsc (strict) + the protocol's tests
bun run --cwd ../runtime test         # engine tests live in @dirijen/runtime
bun ../cli/src/cli.ts adapters --adapter @dirijen/adapter-claude   # load a wrapper, probe it
DIRIJEN_ADAPTERS=@dirijen/adapter-codex,@dirijen/adapter-agy bun ../cli/src/cli.ts adapters
```

The `packages/runtime/test/*.property.test.ts` files are executable invariants, not proofs: [fast-check](https://fast-check.dev/) (a **dev** dependency only — the protocol stays zero-dependency, and the runtime depends on `@dirijen/protocol`, `@dirijen/platform`, and generic `effect`/`valibot` helpers) generates rule sets, state pairs, and event streams and asserts the claims the module headers make — most-restrictive-wins policy resolution in any order, wildcard allows never stretching over compound commands or escaping paths, FSM reachability, and transcript projection (delta concatenation, tool folding, rollback/session cuts, replay determinism). They complement, and do not replace, the example-based tests. On failure fast-check prints a shrunk counterexample with a `seed`; reproduce a found case by passing that seed to `fc.assert`.

## Documentation

| Doc | What is in it |
|---|---|
| [AGENTS.md](./AGENTS.md) | **the boundary**: what belongs in the protocol and what doesn't |
| [01 — Concepts](./docs/01-concepts.md) | the mental model, the patterns, the source layout |
| [02 — API reference](./docs/02-api.md) | interface B: every method, the event stream, error codes |
| [03 — The adapter contract](./docs/03-adapter-contract.md) | interface A, the 29 frozen events, conformance, harness agnosticism |
| [04 — Exec specs (T1, `@dirijen/exec`)](./docs/04-adapters.md) | every spec key, with examples |
| [05 — Lifecycle & attention](./docs/05-lifecycle-and-attention.md) | the state machine, attention, the policy engine |
| [06 — Models](./docs/06-models.md) | listing, selecting, validating, recording |
| [07 — Operations](./docs/07-operations.md) | persistence, process guarantees, testing, **honest limitations** |
| [08 — Field notes](./docs/08-field-notes.md) | the bugs real CLIs taught the protocol (per-harness notes live in each wrapper) |
| **[Customization](./docs/customization/00-index.md)** | **write a wrapper**: exec spec (`@dirijen/exec`), T2 adapter, attention, models, packaging, testing |

## Limitations

This is a prototype. The runtime (over wrapper adapters) supports long-lived sessions, steer, queue, compaction,
rollback, native session import and history paging (`nativeHistory`), config options
(`setConfig`), user shell commands (`shell`), background tasks (`stopTask`), and session
deletion (`delete`). `claude`, `codex` (app server), `opencode` (ACP), `agy` (ACP),
`commandcode` (ACP), and `pi` (RPC) run as long-lived sessions. The full list is in
[07 — Operations §7](./docs/07-operations.md#7-honest-limitations).
