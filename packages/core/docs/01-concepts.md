# 01 — Concepts

> **The Dirijen Protocol.** One contract, one event stream, one session model, one
> transcript, whatever harness is underneath. Core knows no harness; wrappers do.

`@dirijen/core` is the agreed contract that unifies scattered coding-agent
harnesses. It provides the **lifecycle**, so that clients (a desktop or web app, an IDE, a script) can be built on one API. The boundary itself
is in [AGENTS.md](../AGENTS.md).

```
 harness ──▶ wrapper ──▶ Dirijen Protocol ──▶ client
 (a CLI)     (knows ONE   (knows NO harness)   (knows NO harness)
              harness)
```

It is a **library**. No HTTP server, no UI, no listeners. Clients use exactly the
API documented in [02 — API](./02-api.md).

```ts
import { createDirijen } from '@dirijen/core';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapters: [createClaudeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

---

## 1. The problem, stated precisely

Each coding-agent CLI reinvents the same dozen things: a session id, a stream of
events, a transcript, a way to ask a human for permission or an answer, a resume
flag, a model flag, an auth story, a terms-of-service footer.

The differences between them are **vocabulary**, not capability. One CLI ends a
turn with a line whose `type` is `"result"`, another with `"step_finish"`, a
third speaks JSON-RPC and ends with `stopReason`. None of that should reach a
client.

So the work splits in two:

- **The protocol (core)** owns the vocabulary and runs the lifecycle.
- **A wrapper** translates ONE harness into that vocabulary. Whatever that harness
  needs (a control channel, a JSON-RPC protocol such as ACP, a private HTTP
  server) is the wrapper's problem, solved in the wrapper's own package.

## 2. The four unifications

Everything in this package serves these four, and nothing else:

| # | Unified | Why it must be core's, not the caller's |
|---|---|---|
| 1 | **One contract** (interface A) | Adding a harness is a new adapter, never a change here. See [03](./03-adapter-contract.md). |
| 2 | **One event stream** | One ordered, replayable `AsyncIterable` of 28 frozen event types, whatever the transport. |
| 3 | **One session model** | A single 8-state FSM (`starting`, `idle`, `working`, `blocked`, `cancelled`, `exited`, `errored`, `unknown`) with one set of legal operations. |
| 4 | **One transcript** | `messages()` folds the event log into a chat thread — a *projection*, so a UI can reopen it without re-running the harness. |

If a proposed feature does not serve one of these four, it belongs in a consumer.

## 3. Three ways to write a wrapper

| Tier | Mechanism | Cost | Examples |
|---|---|---|---|
| **T0** | The harness speaks a standard protocol, so the wrapper reuses a wrapper-side toolkit | ~20 lines | `@dirijen/adapter-agy`, `-opencode` on `@dirijen/acp` |
| **T1** | An **exec spec**: one TypeScript object, built by `@dirijen/exec`'s `defineExecAdapter` | ~40 lines, type-checked, no parser | `@dirijen/adapter-claude`, `-codex` (`codexSpec`), `-opencode` (`opencodeSpec`) |
| **T2** | A **hand-written adapter** implementing the port (`defineAdapter`) | real code | `@dirijen/adapter-example`, `createCodexAppServer` |

Core ships **zero** transport builders: `@dirijen/exec` owns `defineExecAdapter` and
`replayMapLine` (compiling `rules` into the same mapper live exec runs use), while
`@dirijen/acp` owns ACP. Core knows only `AgentAdapter` / `AgentSession`.

## 4. The five patterns, and where to see them

| Pattern | Where | Enforced by |
|---|---|---|
| **Ports & Adapters** | `contract/adapter.ts` defines `AgentAdapter`; `core/` never imports a wrapper. | `test/boundaries.test.ts` |
| **Strategy + Registry** | `core/registry.ts`. No `if (adapter.id === ...)` anywhere in `core/`. | `test/boundaries.test.ts` |
| **Tagged unions** | Every cross-boundary value. `switch` with a `never` default — a new variant fails the build. | `tsc` |
| **Async generators** | `run(opts): AsyncIterable<AgentEvent>`. `EventEmitter` is banned in `core/`. | `test/boundaries.test.ts` |
| **Table-driven FSM** | `core/fsm.ts` — transitions are data; illegal ones throw in dev, log in prod. | `test/` (property tests) |

Plus two habits that matter as much as the patterns:

- **Data over code.** Supporting a harness is a wrapper, not a PR to core.
- **Capabilities injected, not imported.** All I/O lives in `CoreCtx`
  (`spawn`, `fs`, `clock`, `log`), so tests run the **real** code with a fake
  harness and a temp directory — no mocking library.

## 5. The boundary rule that keeps this small

```
wrapper packages ─▶ @dirijen/core/adapter        (never core's internals)
index/facade/runtime ─▶ core/ ─▶ contract/
core/            ─✗─ wrappers, @dirijen/exec, @dirijen/acp   ← test/boundaries.test.ts
core/src/ & exec/src/ ─✗─ any harness name or comment       ← packages/exec/test/agnostic.test.ts
```

Because core knows nothing about any specific harness, a new harness is a new
wrapper and a new client is a new consumer of the same API. Neither needs
surgery on core. The guarantee and the tests behind it are in
[03 — The adapter contract](./03-adapter-contract.md#7-the-harness-agnosticism-guarantee).

## 6. Three ideas worth knowing before you read the API

### 6.1 The transcript is a projection, not a second source of truth

`messages()` folds the ordered event log into `Message[]`. `project(store.readLog())`
reproduces it exactly, so a UI can reopen a thread without re-running the harness
and the two can never drift. A tool call is **one block whose status changes**
(`in_progress → ok`), not two unrelated events — that is the difference between a
readable thread and a dump. Detail: [02](./02-api.md#messages--the-transcript).

### 6.2 Attention has one event and one operation, not seven methods

An agent stops for at least seven different reasons with different legal answers.
Collapsing them into a boolean `needsPermission` is the most common mistake in
this space. So: one `AttentionRequest` (7 kinds), one `answer()` (8 outcomes).
Detail — including **blocking vs turn-ending** asks — is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

### 6.3 `interactive` is the honest switch

`createDirijen({ interactive: false })` (the default) means *nobody is reading*.
A script must not silently block on a question no one will answer, so unanswered
attention resolves at once. A UI sets `true` and waits for a human. That single
flag is what makes "never hang" testable instead of aspirational.

## 7. Source layout

```
src/
├─ contract/           interface A & B — types only, no logic, no deps
│   adapter.ts          AgentAdapter port, Capabilities, AuthProfile, AdapterInfo, NativeHistoryPage
│   api.ts              interface B — the Dirijen interface
│   attention.ts        AttentionRequest / 7 kinds / 8 outcomes / Acceptance
│   commands.ts         slash commands as metadata + name validation
│   events.ts           the 28 frozen AgentEvent types & 15 RuntimeEvent types
│   index.ts            barrel export of contract types
│   message.ts          the transcript (Message / 13-variant Block)
│   state.ts            the 8-state HarnessState union
│   version.ts          CONTRACT_VERSION
│
├─ data/               pure helpers: no I/O, no state
│   permissions.ts      the canonical permission-mode catalog
│
├─ core/               the lifecycle — imports contract/, never wrappers
│   ctx.ts + ctx/       CoreCtx DI seam (`env.ts`, `fs.ts`, `process.ts`)
│   session/            modular session collaborators (`factory`, `guards`, `handles`, `lifecycle`, `models`, `queue`, `reducer`, `turn`)
│   sessions.ts         session manager wiring create/prompt/interrupt/steer/resume/history/setModel
│   fsm.ts              the 8-state lifecycle, as data
│   bus.ts              ordered event stream, backpressure, lag notices
│   store.ts            sessions, attention, and the durable event log
│   policy.ts           rule matching, most-restrictive-wins
│   attention.ts        the router: idempotency, generation guard
│   transcript.ts       event log -> Message[] (the projection)
│   registry.ts         adapter lookup
│   errors.ts           12 error codes and typed classes
│
├─ adapter-authoring.ts  `@dirijen/core/adapter` — `defineAdapter` + contract + `createCtx` + errors
├─ facade.ts             interface B facade returned by `createDirijen`
├─ runtime.ts            composition root (wiring core modules)
└─ index.ts              interface B (what clients import)
```

Transport builders (`@dirijen/exec`, `@dirijen/acp`) and the CLI/conformance runner
(`@dirijen/cli`) live in their own packages: core ships no transport builders, no CLI,
and no default adapters.

## 8. Where to go next

- To **use** core → [02 — API](./02-api.md).
- To **write a wrapper** → [Customization](./customization/00-index.md) and [04 — Exec specs](./04-adapters.md).
- To **understand a bug we hit** → [08 — Field notes](./08-field-notes.md), and each wrapper's README.
- To know **what is not finished** → [07 — Operations §7](./07-operations.md#7-honest-limitations).
