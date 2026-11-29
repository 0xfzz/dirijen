# @dirijen/adapter-agy

> Wraps Antigravity (`agy acp`) over ACP, using `@dirijen/acp`.

agy has no exec-mode approval channel, so this wrapper drives it over ACP (JSON-RPC 2.0 over stdio), where it can genuinely ask mid-turn. **Choosing ACP is this wrapper's decision**: the protocol does not know ACP exists. The ACP transport is the separate `@dirijen/acp` toolkit.

Its auth footer is `orchestratorConsumerOAuth: 'prohibited'`: agy refuses machine-generated prompts on consumer OAuth. Core records this footer but does not enforce it, so a script that drives agy with machine-generated prompts on consumer OAuth is outside what this wrapper supports.

This is a **wrapper**: it translates one harness into the
[Dirijen Protocol](../core/AGENTS.md). Core knows nothing about this harness;
everything specific to it lives in this package.

## Use it

```ts
import { createDirijen } from '@dirijen/core';
import { createAgyAdapter } from '@dirijen/adapter-agy';

const dirijen = await createDirijen({ adapters: [createAgyAdapter()] });
```

From the CLI: `dirijen adapters --adapter @dirijen/adapter-agy`.

## Verified

`agy` **1.5.19**, model `gemini-4-hydrogen-high`: live ACP runs plus the fixtures in `test/fixtures/`.

Long-lived sessions (2026-11-29, `DIRIJEN_LIVE_AGY=1`): memory across turns in one session with a
stable native id, and an interrupt that ends a held turn as `cancelled`. The one-process guarantee
is covered by the fake-agent tests in `packages/acp/test/session.test.ts`.

## Tests

```bash
npm test     # tsc + node --test: fixture replay, argv shapes, and the harness's
             # own --help (skipped when the binary is not installed)
```

## Field notes: `agy` 1.5.19 — the one that can ask

`agy` has no exec-mode approval channel — `--dangerously-skip-permissions` is
all-or-nothing — so the **only** way it can ask is ACP. Implementing that transport
closed the last real gap in the design.

### 9. A question is not a permission prompt

`agy`'s `ask_question` is emitted as an ordinary `tool_call` and the turn then
**ends**; `session/request_permission` instead **blocks**. My first implementation
mapped only the permission case, so a question would have been rendered as a tool
card and the user would **never have been asked**.

**Fix:** the `behaviour` field (`blocking` | `turn-ending`), declared per harness.

**And the mapping is data, not code.** The first fix hardcoded `ask_question`,
`is_multi_select` and `args.CommandLine` inside `transport/acp.ts` — which broke the
boundary rule and meant a **second** ACP harness would have had its question
silently rendered as a tool card. Every harness now declares its own vocabulary
(`attention.question`, `attention.permission`), and a boundary test fails the
build if harness vocabulary reappears in `transport/`.

`test/question.test.ts` Q2b proves the point: a harness with camelCase fields and
object-shaped options maps correctly with **no code change at all**.

### 10. `stopReasonP is not defined`

A mechanical edit deleted a `const` while leaving its use, so the turn *completed
correctly* and then the generator **crashed afterwards** — reporting `errored` for a
turn that had actually worked. The transcript and the tool result were already
correct, which is what made it confusing.

**Fix:** covered by the strict typecheck and by a live run (a gen that throws after
`turn.completed` is a real failure mode, not a type error the tests would catch).

### 11. The model was silently ignored

The ACP transport copied the requested model into our own `session.started` event
but **never sent it to the harness**. A user who picked a model got a different one
with no error. Separately, `session/set_model` does not survive a new process
(verified: after `session/load`, `agy` reverts to its default), so re-sending it
every turn is required.

**Fix:** see [06 — Models](../core/docs/06-models.md). The bug class is now a typed refusal:
an adapter that declares no way to select a model returns `MODEL_UNSUPPORTED`
rather than pretending.
