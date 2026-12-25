# 01 — Concepts

> **The Dirijen Protocol.** One contract, one event stream, one session model, one
> transcript, whatever harness is underneath. Core knows no harness; wrappers do.

`@dirijen/protocol` is the agreed contract that unifies scattered coding-agent
harnesses. It is the pure contract — types, constants, and pure helpers, with no
I/O and no state. The **lifecycle** it describes is executed by
`@dirijen/runtime`, so that clients (a desktop or web app, an IDE, a script) can
be built on one API. The boundary itself is in [AGENTS.md](../AGENTS.md).

```
 harness ──▶ wrapper ──▶ Dirijen Protocol ──▶ client
 (a CLI)     (knows ONE   (knows NO harness)   (knows NO harness)
              harness)
```

It is a **library**. No HTTP server, no UI, no listeners. Clients use exactly the
API documented in [02 — API](./02-api.md).

```ts
import { createDirijen } from '@dirijen/runtime';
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

- **The protocol** owns the vocabulary; **`@dirijen/runtime`** runs the lifecycle
  it describes.
- **A wrapper** translates ONE harness into that vocabulary. Whatever that harness
  needs (a control channel, a JSON-RPC protocol such as ACP, a private HTTP
  server) is the wrapper's problem, solved in the wrapper's own package.

## 2. The four unifications

Everything in this package serves these four, and nothing else:

| # | Unified | Why it must be core's, not the caller's |
|---|---|---|
| 1 | **One contract** (interface A) | Adding a harness is a new adapter, never a change here. See [03](./03-adapter-contract.md). |
| 2 | **One event stream** | One ordered, replayable `AsyncIterable` of 29 frozen event types, whatever the transport. |
| 3 | **One session model** | A single 8-state FSM (`starting`, `idle`, `working`, `blocked`, `cancelled`, `exited`, `errored`, `unknown`) with one set of legal operations. |
| 4 | **One transcript** | `messages()` folds the event log into a chat thread — a *projection*, so a UI can reopen it without re-running the harness. |

If a proposed feature does not serve one of these four, it belongs in a consumer.

## 3. Three ways to write a wrapper

| Tier | Mechanism | Cost | Examples |
|---|---|---|---|
| **T0** | The harness speaks a standard protocol, so the wrapper reuses a wrapper-side toolkit | ~20 lines | `@dirijen/adapter-agy`, `-opencode` on `@dirijen/acp` |
| **T1** | An **exec spec**: one TypeScript object, built by `@dirijen/exec`'s `defineExecAdapter` | ~40 lines, type-checked, no parser | `@dirijen/adapter-claude`, `-codex` (`codexSpec`), `-opencode` (`opencodeSpec`) |
| **T2** | A **hand-written adapter** implementing the port (`defineAdapter`) | real code | `@dirijen/adapter-example`, `createCodexAppServer` |

The protocol ships **zero** transport builders: `@dirijen/exec` owns `defineExecAdapter` and
`replayMapLine` (compiling `rules` into the same mapper live exec runs use), while
`@dirijen/acp` owns ACP. The contract knows only `AgentAdapter` / `AgentSession`.

## 4. The five patterns, and where to see them

| Pattern | Where | Enforced by |
|---|---|---|
| **Ports & Adapters** | `contract/adapter.ts` defines `AgentAdapter`; the protocol never imports a wrapper (the runtime's registry is in `packages/runtime/src/registry.ts`). | `packages/protocol/test/purity.test.ts`, `packages/runtime/test/boundaries.test.ts` |
| **Strategy + Registry** | `packages/runtime/src/registry.ts`. No `if (adapter.id === ...)` anywhere in the protocol or runtime. | `packages/runtime/test/boundaries.test.ts` |
| **Tagged unions** | Every cross-boundary value. `switch` with a `never` default — a new variant fails the build. | `tsc` |
| **Async generators** | `run(opts): AsyncIterable<AgentEvent>`. `EventEmitter` is banned in `contract/`. | `packages/protocol/test/purity.test.ts` |
| **Table-driven FSM** | `packages/runtime/src/fsm.ts` — transitions are data; illegal ones throw in dev, log in prod. | `packages/runtime/test/` (property tests) |

Plus two habits that matter as much as the patterns:

- **Data over code.** Supporting a harness is a wrapper, not a PR to the protocol.
- **Capabilities injected, not imported.** All I/O goes through the injected
  `AdapterCtx` port defined here (`spawn`, `fs`, `fetch`, `clock`, `log`),
  implemented by `@dirijen/platform`'s `createCtx` by default, so tests run the
  **real** runtime code with a fake harness and a temp directory — no mocking library.
  `fs` is the single canonical `FileSystem` port (`contract/fs.ts`).

## 5. The boundary rule that keeps this small

```
wrapper packages ─▶ @dirijen/protocol/adapter        (never protocol internals)
runtime ─▶ @dirijen/protocol                         (types and pure helpers only)
protocol ─✗─ node:*, bun:*, any package import   ← packages/protocol/test/purity.test.ts
protocol/src/, runtime/src/, exec/src/, coordination/src/, acp/src/,
protocol/test/ & runtime/test/ ─✗─ any harness name or comment
                                                    ← packages/exec/test/agnostic.test.ts
```

Because the protocol (and the runtime) know nothing about any specific harness,
a new harness is a new wrapper and a new client is a new consumer of the same
API. Neither needs surgery on the protocol. The guarantee and the tests behind it are in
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

This package (`packages/protocol/src/`) is the pure contract only:

```
src/
├─ contract/           interface A & B — types only, no logic, no deps
│   adapter.ts          AgentAdapter port, Capabilities, AuthProfile, AdapterInfo, NativeHistoryPage
│   api.ts              interface B — the Dirijen interface
│   attention.ts        AttentionRequest / 7 kinds / 8 outcomes / OnNoAnswer / Acceptance
│   commands.ts         slash commands as metadata + name validation
│   ctx.ts              AdapterCtx *interface* (the injected-I/O port)
│   events.ts           the 29 frozen AgentEvent types & 20 RuntimeEvent types
│   index.ts            barrel export of contract types
│   integrations.ts     built-in harness integration types
│   mcp.ts              McpServerStatus + mergeMcpStatus
│   message.ts          the transcript shapes (Message / 13-variant Block)
│   primitives.ts       shared event/transcript/tool literal unions
│   recall.ts           session recall/search/view/digest types
│   state.ts            the 8-state HarnessState union
│   tool.ts             canonical ToolActivity / ToolContent / ToolMediaRef + mergeToolActivity + MCP name parsing
│   version.ts          CONTRACT_VERSION
│
├─ adapter.ts          `@dirijen/protocol/adapter` — `defineAdapter` + contract types + AdapterCtx types + errors
├─ errors.ts           DirijenError codes and typed classes
├─ ids.ts              branded-id guards/constructors (`as*`/`is*`)
├─ permissions.ts      the canonical permission-mode catalog
├─ prompt-block.ts     `@dirijen/protocol/prompt-block` — pure prompt-block builder/parser
├─ pure.ts             canonical pure helpers (`isRecord`, `parseJson`, `escapeRegex`, `fnv1a32`)
└─ index.ts            interface B types (what clients import)
```

The lifecycle that *runs* this contract — sessions, the FSM, the bus, the store,
`project`, attention routing, policy, recall, tool-media ingestion — lives in
[`packages/runtime/src/`](../../runtime/src): `sessions/`, `views/`, `fsm.ts`, `bus.ts`,
`store.ts`, `store-migrate.ts`, `store-validators.ts`, `transcript.ts`, `media.ts`, `policy.ts`,
`attention.ts`, `recall.ts`, `recall-runtime.ts`, `redact.ts`, `ring-buffer.ts`,
`defaults.ts`, `runtime.ts`, `facade.ts`, and `registry.ts`. The concrete `AdapterCtx` implementation
(`createCtx`, `ctx/{env,fs,process,process-info}.ts`), the SQLite drivers, and the
content-addressed media store behind the interfaces above live in
[`packages/platform/src/`](../../platform/src).

Transport builders (`@dirijen/exec`, `@dirijen/acp`) and the CLI/conformance runner
(`@dirijen/cli`) live in their own packages: the protocol ships no transport
builders, no CLI, and no default adapters.

## 8. Where to go next

- To **use** the runtime → [02 — API](./02-api.md).
- To **write a wrapper** → [Customization](./customization/00-index.md) and [04 — Exec specs](./04-adapters.md).
- To **understand a bug we hit** → [08 — Field notes](./08-field-notes.md), and each wrapper's README.
- To know **what is not finished** → [07 — Operations §7](./07-operations.md#7-honest-limitations).
