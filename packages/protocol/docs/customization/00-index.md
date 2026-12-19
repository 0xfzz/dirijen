# Customization — writing a wrapper

How to write a **wrapper** that translates **your** CLI into the Dirijen Protocol,
so it speaks the same event stream, session model and transcript as every other
wrapper. A wrapper lives in its own package and imports `@dirijen/protocol/adapter`
(plus `@dirijen/exec` for NDJSON/stdio specs or `@dirijen/acp` for ACP harnesses).
Core ships no harness, so this is also how the real ones (`packages/adapter-*`) are
built.

The reference for *what each key means* is in [04 — Exec specs](../04-adapters.md)
and [03 — The adapter contract](../03-adapter-contract.md). These docs are the
**how**: pick a path, follow it, ship it.

---

## 1. Pick your path

```
Does your CLI already speak ACP (JSON-RPC 2.0 over stdio)?
├─ yes → an ACP spec built with @dirijen/acp: defineAcpAdapter({ id, name, argv, probe, auth, ... }) → 03 & 05
│        (a wrapper-side toolkit: core does not know ACP)
└─ no
   ├─ Does it print one JSON object per line (NDJSON)?
   │   ├─ yes, and the fields map 1:1 to events
   │   │        → typed ExecAdapterSpec with @dirijen/exec          → 01
   │   └─ yes, but the mapping needs logic (state, grouping,
   │            a field that means different things per type)
   │            → T2 TypeScript adapter (`@dirijen/protocol/adapter`) → 02
   └─ no (free text, a bespoke protocol, a library)
                → T2 TypeScript adapter (`@dirijen/protocol/adapter`) → 02
```

Then, by what your harness can do:

| Your CLI… | Read |
|---|---|
| can ask for permission / ask questions **mid-turn** | [03 — Attention](./03-attention-in-your-harness.md) |
| cannot ask (one-shot `exec`-mode CLIs) | [03 §5](./03-attention-in-your-harness.md#5-when-your-harness-cannot-ask) |
| lets you pick a model | [05 — Models](./05-add-model-selection.md) |
| should ship as a package others can install | [04 — Package & share](./04-package-and-share.md) |
| you want to prove correct before trusting it | [06 — Test & ship](./06-test-and-ship.md) |
| is misbehaving right now | [07 — Troubleshooting](./07-troubleshooting.md) |

---

## 2. What you get for free

Write a wrapper, and everything any other wrapper gets, yours gets, because it is
the same code path:

- one ordered, replayable **event stream** (29 agent event types)
- the **session state machine** (`starting → idle → working → blocked` + `cancelled`/`exited`/`errored`/`unknown`)
- a **transcript** (`messages()`) folded from the log, re-openable without
  re-running your harness
- **persistence** across restarts, with a lock
- **attention** (permission / question / …), idempotent and generation-guarded
- **policy** answers (no human needed), and the "never hang" guarantee
- **process-tree cleanup** (when built via `@dirijen/exec` / `@dirijen/acp` — see §4)
- the **conformance checks** (`@dirijen/cli`: `dirijen conformance`) and CLI commands
  (`adapters`, `run`, `models`, `sessions`, `read`, `attention`)

You write **only** the part that is different: how to launch your binary, and how
to read its output.

---

## 3. The contract & toolkit surfaces

| Surface | Import | For |
|---|---|---|
| **T0 — ACP toolkit** | `@dirijen/acp` | harnesses speaking ACP |
| **T1 — exec builder** | `@dirijen/exec` | typed NDJSON/stdio specs (`defineExecAdapter`) |
| **T2 — protocol adapter port** | `@dirijen/protocol/adapter` | hand-written adapters (`defineAdapter`), contract types, the `AdapterCtx` interface, typed errors, `PERMISSION_MODE_IDS` |

`@dirijen/protocol/adapter` contains **no runtime, no sessions, and no transport builders**
— only `contract/*` types (minus `api.ts`), `defineAdapter`, the `AdapterCtx` types
(its implementation is `createCtx` in `@dirijen/platform`), typed errors, and
`PERMISSION_MODE_IDS`, making it impossible for any wrapper to reach a private runtime hook.

```ts
import { defineAdapter, CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import type { AgentAdapter, RunOptions, AgentEvent, Model } from '@dirijen/protocol/adapter';
```

---

## 4. How an adapter reaches core

There is no adapter directory any more — no file to drop, no scan at startup.
Every wrapper passes a built `AgentAdapter` to `createDirijen`:

```ts
import { createDirijen } from '@dirijen/runtime';
import { defineExecAdapter } from '@dirijen/exec';

await createDirijen({
  adapters: [defineExecAdapter(museSpec), myConstructedOne],
});
```

Both register with `source: 'user'`. Core registers **nothing** by default: a
client installs exactly the wrappers it wants (the real ones are
`@dirijen/adapter-{claude,codex,opencode,agy,pi}`). From `@dirijen/cli`, load a wrapper
with `--adapter <module>`; its default export is an adapter, exec spec, or array of
them.

> **A note on process cleanup.** A T1 spec built with `@dirijen/exec`'s
> `defineExecAdapter` runs through `spawnExecChild` / `AdapterCtx.spawn`, so it gets
> its own process group, `PWD` aligned to `cwd`, `SIGTERM → SIGKILL`, and no orphans.
> A **hand-written `defineAdapter` spawns its own child** and must honour
> `opts.signal` — core can only abort the `AsyncIterable`.
> [02 §6](./02-write-a-typescript-adapter.md#6-owning-the-process) shows the pattern.
