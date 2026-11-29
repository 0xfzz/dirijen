# Customization — writing a wrapper

How to write a **wrapper** that translates **your** CLI into the Dirijen Protocol,
so it speaks the same event stream, session model and transcript as every other
wrapper. A wrapper lives in its own package and imports only
`@dirijen/core/adapter`. Core ships no harness, so this is also how the real ones
(`packages/adapter-*`) are built.

The reference for *what each key means* is in [04 — Adapters](../04-adapters.md)
and [03 — The adapter contract](../03-adapter-contract.md). These docs are the
**how**: pick a path, follow it, ship it.

---

## 1. Pick your path

```
Does your CLI already speak ACP (or another JSON-RPC protocol)?
├─ yes → an ACP spec with @dirijen/acp: { argv: ['mytool', 'acp'] }  → 01, then 03
│        (a wrapper-side toolkit: core does not know ACP)
└─ no
   ├─ Does it print one JSON object per line (NDJSON)?
   │   ├─ yes, and the fields map 1:1 to events
   │   │        → typed spec (TypeScript, no code)                  → 01
   │   └─ yes, but the mapping needs logic (state, grouping,
   │            a field that means different things per type)
   │            → T2 TypeScript adapter                        → 02
   └─ no (free text, a bespoke protocol, a library)
                → T2 TypeScript adapter                        → 02
```

Then, by what your harness can do:

| Your CLI… | Read |
|---|---|
| can ask for permission / ask questions **mid-turn** | [03 — Attention](./03-attention-in-your-harness.md) |
| cannot ask (most `exec`-mode CLIs) | [03 §5](./03-attention-in-your-harness.md#5-when-your-harness-cannot-ask) |
| lets you pick a model | [05 — Models](./05-add-model-selection.md) |
| should ship as a package others can install | [04 — Package & share](./04-package-and-share.md) |
| you want to prove correct before trusting it | [06 — Test & ship](./06-test-and-ship.md) |
| is misbehaving right now | [07 — Troubleshooting](./07-troubleshooting.md) |

---

## 2. What you get for free

Write a wrapper, and everything any other wrapper gets, yours gets, because it is
the same code path:

- one ordered, replayable **event stream** (13 types)
- the **session state machine** (`starting → idle → working → blocked → done`)
- a **transcript** (`messages()`) folded from the log, re-openable without
  re-running your harness
- **persistence** across restarts, with a lock
- **attention** (permission / question / …), idempotent and generation-guarded
- **policy** answers (no human needed), and the "never hang" guarantee
- **process-tree cleanup** (for specs — see the note in §4)
- the **conformance battery** (C1–C18) and CLI commands
  (`adapters`, `run`, `models`, `sessions`, `read`, `attention`)

You write **only** the part that is different: how to launch your binary, and how
to read its output.

---

## 3. The two contract surfaces

| Surface | Import | For |
|---|---|---|
| **T1 — spec** | (a `.ts` file) | almost everything |
| **T2 — adapter** | `@dirijen/core/adapter` | the irregular cases |

`@dirijen/core/adapter` re-exports **`contract/` and nothing else** — no runtime,
no transports, no sessions — plus `defineAdapter`. That is what makes it safe for
a spec *and* a third-party package to depend on, and impossible for either to
reach a private hook.

```ts
import { defineAdapter, CONTRACT_VERSION } from '@dirijen/core/adapter';
import type { AgentAdapter, RunOptions, AgentEvent, Model } from '@dirijen/core/adapter';
```

---

## 4. How an adapter reaches core

There is no adapter directory any more — no file to drop, no scan at startup.
An adapter reaches core in exactly two ways, both passed to `createDirijen`:

```ts
await createDirijen({
  adapterSpecs: [museSpec],       // a typed spec; core builds it with its own ctx
  adapters: [myConstructedOne],   // or an AgentAdapter you built yourself
});
```

Both register with `source: 'user'`. Core registers **nothing** by default: a
client installs exactly the wrappers it wants (the real ones are
`@dirijen/adapter-{claude,codex,opencode,agy}`). From the CLI, load a wrapper with
`--adapter <module>`; its default export is the adapter or spec.

> **A note on process cleanup.** A spec's process is spawned by core
> (`CoreCtx.spawn`), so it gets its own process group, SIGTERM→SIGKILL, and no
> orphans. A **hand-written `defineAdapter` spawns its own child** and must honour
> `opts.signal` — core can only abort the `AsyncIterable`.
> [02 §6](./02-write-a-typescript-adapter.md#6-owning-the-process) shows the pattern.
