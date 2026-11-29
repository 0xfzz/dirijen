# 03 — The adapter contract (interface A)

Interface A is **the only way a harness gets in**. `core/` defines this port and
depends on nothing concrete; it **never** imports `adapters/`. That is the
mechanical form of the rule *"no vendor-specific logic in core."*

A PR that branches on `adapter.id` inside `core/` is rejected in review — and by a
test ([§7](#7-the-harness-agnosticism-guarantee)).

---

## 1. The port: `AgentAdapter`

```ts
interface AgentAdapter {
  contract: ContractVersion;   // unknown major ⇒ refuse, never guess
  id: string;                  // the binary name, lowercased: `agy`, not `antigravity`
  name: string;
  homepage?: string;
  capabilities: Capabilities;
  auth: AuthProfile;           // the compliance footer — MANDATORY
  attention: AttentionCapabilities;
  tier: 'T0' | 'T1' | 'T2';    // for diagnostics
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';  // where a decision landed

  probe(env?): Promise<ProbeResult>;

  run(opts: RunOptions): AsyncIterable<AgentEvent>;   // the baseline. Required.

  openSession?(opts: SessionLaunch): Promise<AgentSession>; // one long-lived session, reused across turns
  listNativeSessions?(opts): Promise<NativeSessionInfo[]>;  // the harness's own sessions, for import
  resumeArgv(nativeId: string): string[];                   // ≤64 elems / 8 KiB
  answer?(sessionId, requestId, generation, outcome): Promise<Acceptance>;
  steer?(sessionId, text: string): Promise<void>;           // process-per-turn fallback; a handle's steer wins
  /**
   * Run the harness's own login. Only meaningful when `capabilities.login`.
   *
   * Cancelling is a property of the CHANNEL, not of a method on the adapter. A
   * process-per-turn adapter is cancelled by its `AbortSignal`: the transport stops
   * the tree. A long-lived `AgentSession` may implement `interrupt()`, which asks
   * the harness to stop its own turn and unwind; core waits a grace period, then
   * closes the handle if the harness does not comply.
   */
  login?(opts?: { env?: Record<string, string>; signal?: AbortSignal }): Promise<{
    ok: boolean;
    detail: string;
  }>;
  models?(env?): Promise<Model[]>;
  /** The autonomy modes this harness offers; surfaces as AdapterInfo.permissions.modes. */
  permissionModes?(): PermissionMode[];
}
```

`run` is an **async generator**, not callbacks or an emitter — a caller consumes
harness output with `for await`, with backpressure and cancellation for free.
`EventEmitter` is banned in `core/` (and tested).

`permissionModes()` is optional and usually **derived**: both builders implement it
from `spec.permissions.modes`, so a spec that declares a mapping gets it for free.
Return `[]` (not a guess) when the harness has no mode your transport can actually
set — `AdapterInfo.permissions.modes` is what a UI offers, so an invented mode is a
promise that fails at launch. `PermissionMode` is `{ id, name, detail? }`; the
canonical ids are `ask`, `accept-edits`, `plan`, `bypass`.

`RunOptions` (what the adapter is handed):

```ts
{
  sessionId, cwd, prompt,
  model?, permissionMode?, addDirs?,
  resume?,                 // a native session id to continue
  signal?, env?,
  attention: AttentionBinding,   // see §5
}
```

### `ProbeResult` is a value, not an exception

```ts
type ProbeResult =
  | { installed: false; reason: string }
  | { installed: true; binary: string; version: string; auth: AuthState };
```

"Not installed" is a **normal answer**. Nothing throws because a CLI is missing.

### `Capabilities`

Two kinds of flag, and the difference is load-bearing — it is what stops this
object becoming a wish list.

**Gating** flags are *read*: core refuses the work with a typed error before a
process is spawned. A gating flag of `false` is a promise that the corresponding
call fails cleanly rather than silently dropping your value. Every one of them is
**derived** from the spec field that makes it possible (§10 of
[04](./04-adapters.md)), so a spec cannot declare what it cannot deliver.

| Gating field | Meaning |
|---|---|
| `resume` | can continue a previous session |
| `mcp` | `RunOptions.mcpServers` can be delivered |
| `images` | `RunOptions.attachments` can be delivered |
| `selectModel?` | can the model be chosen? `false` makes a requested model a typed `MODEL_UNSUPPORTED` refusal instead of being silently ignored. Omitted = "the adapter handles `RunOptions.model` itself". |
| `commands?` | advertises a slash-command catalogue (`sessions.commands()`) |
| `fork?` | `sessions.fork()` is legal |
| `modes?` | `sessions.setMode()` is legal |
| `structuredOutput?` | `PromptOpts.outputSchema` can be enforced |
| `effort?` | `PromptOpts.effort` can be applied |
| `login?` | `adapters.login()` exists |
| `cancel?` | `interrupt()` sends the harness's own cancel request (if its wrapper's protocol has one) and lets it unwind, instead of only killing the tree |

**Descriptive** flags describe the transport, not an action, so nothing in core
branches on them and a spec may declare them freely:

| Descriptive field | Meaning |
|---|---|
| `streaming` | emits incremental deltas |

There is deliberately no flag for *which protocol* a wrapper speaks (ACP, a
private server, NDJSON): that is the wrapper's business, and no client should
branch on it. `tier` is there for diagnostics.

### `AuthProfile` — the compliance footer (mandatory)

```ts
{
  allowed: ('api-key' | 'oauth-personal' | 'cloud' | 'none')[],
  orchestratorConsumerOAuth: 'allowed' | 'discouraged' | 'prohibited',
  requiresUnmodifiedBinary: boolean,
}
```

`prohibited` means the harness forbids driving its consumer OAuth with
machine-generated prompts. Core records this in the footer and does not enforce it.
`agy` sets this. See [07 §5](./07-operations.md#5-compliance-footer).

---

## 2. The 15 frozen `AgentEvent` types

> `commands` and `session.info` were added as a **minor** bump. Both are *state*
> announcements rather than turn output, so a consumer that ignores them still
> sees a correct conversation — it just cannot offer a command palette or show a
> thread the harness renamed.

This is the whole vocabulary a harness must speak. It is frozen: a new variant is
a contract version bump.

| Event | Payload |
|---|---|
| `session.started` | `sessionId`, `cwd?`, `model?`, `availableModels?` |
| `turn.started` | `turnId?` |
| `text.delta` | `text` |
| `thinking.delta` | `text` |
| `tool.call` | `id`, `name`, `input?`, `title?` |
| `tool.result` | `id`, `status: 'ok' \| 'failed'`, `result?`, `title?`, `name?`, `input?` |
| `plan` | `id?`, `steps: PlanStep[]`, `title?` |
| `commands` | `commands: Command[]` — the catalogue, a **replacement** list |
| `session.info` | `sessionId?`, `title?` |
| `permission.request` | `request: AttentionRequest` |
| `usage` | `inputTokens?`, `outputTokens?`, `cachedInputTokens?`, `costUsd?` |
| `state` | `state: HarnessState`, `reason?` |
| `turn.completed` | `stopReason`, `usage?` |
| `error` | `message`, `code?`, `fatal?` |
| `raw` | `transport: string` (`exec` from core's builder, or whatever a wrapper calls its own channel), `payload` |

`AGENT_EVENT_TYPES` is exported so a consumer (and the conformance battery) can
check membership.

**Anything unmappable becomes `raw` — never dropped, never a crash.** That is C5,
and it is why an unknown event is a normal occurrence rather than a bug.

### `HarnessState`

```
starting · idle · working · blocked · done · cancelled · exited · errored · unknown
```

The transitions are data in `core/fsm.ts`; the model is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

---

## 3. Declaring an adapter in code: `defineAdapter`

For a T2 adapter, import from `@dirijen/core/adapter`:

```ts
import { defineAdapter } from '@dirijen/core/adapter';
import type { RunOptions, AgentEvent } from '@dirijen/core/adapter';

export const exampleAdapter = defineAdapter({
  id: 'example',
  name: 'Example Harness',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    yield { type: 'session.started', sessionId: 's1', cwd: opts.cwd };
    yield { type: 'text.delta', text: opts.prompt };
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
  resumeArgv: (id) => ['example-agent', '--continue', id],
});
```

`defineAdapter` **stamps the contract version** and fills the capability/attention
defaults (`tier: 'T2'`, `streaming: true`, `structured: false`, …), so an author
writes only what makes their harness different. Authoring mistakes throw **at
import time**, not at the first turn:

- `id` must be a lowercase slug (it is the binary name).
- `run`, `probe` and `resumeArgv` are required.

This is the port every wrapper gets, and **every wrapper gets the same one**: core
ships none of its own, so no wrapper can depend on a private hook another could
not use. Proof: `test/third-party-adapter.test.ts` runs an adapter from a
**separate npm package** that imports only `@dirijen/core/adapter`.

---

## 4. The three tiers

| Tier | How | Cost | Where it lives |
|---|---|---|---|
| **T0** | the harness speaks a standard protocol; the wrapper reuses a wrapper-side toolkit | ~20 lines | a wrapper package, e.g. `@dirijen/adapter-agy` on `@dirijen/acp` |
| **T1** | an **exec spec** (`defineExecAdapter`, built by core) | ~40 lines of TypeScript | a wrapper package, passed as `adapterSpecs: [...]` |
| **T2** | a **TypeScript adapter** (`defineAdapter`) | real code | a wrapper package, passed as `adapters: [...]` |

Every tier lives **outside** core.

`core` compiles a spec's `rules` into the **same mapper** the live transport runs,
so the tiers cannot diverge. See
[04 — Adapters](./04-adapters.md) for the T1 reference.

---

## 5. Attention capabilities (the `AttentionBinding` handoff)

The port's hardest rule:

> **If the adapter cannot ask, core MUST resolve attention at launch via a declared
> policy. It MUST NOT emit a request it cannot deliver, and MUST NOT hang.**

`attention.structured === true` means a real request/response channel exists. When
it is `false`, the adapter declares `onNoAnswer` and is pre-authorised or denied —
conformance C11 enforces this.

```ts
interface AttentionBinding {
  canAsk: boolean;                 // attention.structured
  interactive: boolean;            // is anyone able to answer? (human OR policy)
  onRequest?: (draft) => Promise<AttentionOutcome>;  // the intercept channel, when canAsk
  preAuthorize?: { allow: string[]; deny: string[] }; // native allow/deny, when policyBinding
  onNoAnswer: 'deny' | 'cancel' | 'defer' | 'allow_once';  // never hang
  timeoutMs?: number;
}
```

`attention.persistence` is `'none' | 'session' | 'project' | 'global'` — who
remembers an "always allow". **It is always the harness, never us.**

The full attention model (7 kinds, 8 outcomes, blocking vs turn-ending, the
generation guard) is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

---

## 6. Conformance: C1–C18

> *A contract without tests drifts.*

`dirijen conformance <adapter>` (or `node src/conformance/run.ts`) runs a fixed
battery against any adapter — spec or code. Checks that need a live harness
report an honest `skip`, never a silent pass: *a green tick that never ran is
worse than an honest gap.*

| # | Check | Where it runs |
|---|---|---|
| **C1** | `probe()` resolves a binary and a parseable version | offline ✅ |
| C2 | `run()` emits `session.started` first, with a non-empty `sessionId` | live / fixture |
| C3 | exactly one `turn.completed` per turn, with a `stopReason` | live / fixture |
| C4 | every emitted event validates against the 15 frozen types | live / fixture |
| C5 | unmappable input becomes `raw` and does not throw | live / fixture |
| **C6** | `resumeArgv(id)` is bare-command-first, ≤64 elems, ≤8 KiB | at spec load |
| C7 | `permissions` maps every mode, or declares the ones it cannot | spec load |
| **C8** | the `auth` footer is present and well-formed | offline ✅ |
| C9 | a fixture replay produces **byte-identical** normalized output | fixtures |
| C10 | `--permission ask` with no answerer **denies rather than hangs** | live |
| **C11** | `structured === false` ⇒ a required `onNoAnswer` is declared, and it never emits `permission.request` | offline ✅ |
| C12 | with no answerer and the default policy, the run **terminates** (deny) instead of hanging | `test/attention.test.ts` |
| C13 | answering twice yields the same recorded outcome (`already_answered`) | `test/attention.test.ts` |
| C14 | an answer with a stale `generation` returns `stale_generation` and changes nothing | `test/attention.test.ts` |
| C15 | an answer originating **inside** the requesting session is rejected | `test/attention.test.ts` |
| C16 | `cancelled` and `rejected` are distinguishable end-to-end (persistence differs) | `test/attention.test.ts` |
| C17 | a blocked session restores as `expired`, not as an actionable request, after a restart | `test/attention.test.ts` |
| C18 | `--status-osc` emits a well-formed OSC 7501 line whose `kind` matches | **not yet** — `core/status-osc.ts` ships, but no check and no test |

**C9 is the anti-drift mechanism.** Record the harness's real output once, replay
it forever. The recordings live **with each wrapper** (`packages/adapter-*/test/fixtures/`)
and replay through core's `replayMapLine`, which is the same `compileRules` the
live transport uses.

---

## 7. The harness-agnosticism guarantee

Support for a harness lives in exactly one place, **its wrapper package**, and
nowhere in core. That is not a promise, it is these tests:

| Test | What it proves |
|---|---|
| **`agnostic.test.ts` A** | A harness with a *different envelope* (`kind` not `type`, nested `body`), a *different resume flag* (`--continue-with`), and *JSON-encoded stdin* runs correctly, declared **only** in the spec. |
| **`agnostic.test.ts` E** | A hand-written `AgentAdapter` (T2) registers and runs with no spec, producing the **same** normalized transcript. |
| **`agnostic.test.ts` C** | No code under `src/` may name a harness. Walks the **TypeScript AST**, so identifiers (`isClaude`), template parts and folded concatenation (`'cla' + 'ude'`) are caught. **C2** proves each evasion is flagged. |
| **`agnostic.test.ts` C1** | Not even a **comment** under `src/` may name a harness: a generic field that needs a vendor to explain it is not generic yet. |
| **`boundaries.test.ts`** | No harness vocabulary in `transport/`; `core/` may not import `adapters/`; core imports **no wrapper package** and has no runtime dependencies; `EventEmitter` is banned in `core/`. |
| **`third-party-adapter.test.ts`** | An adapter in a **separate package** imports only `@dirijen/core/adapter` and runs unchanged. |

Audited result:

```
harness names in generic code:        (none)
hardcoded CLI flags in generic code:  (none)
```

All of `src/` is generic. A harness name may appear **only** in its wrapper's
package.

### The boundary rule

```
wrappers      ─▶ @dirijen/core/adapter
index/runtime ─▶ core/ ─▶ contract/
adapters/     ─▶ contract/          (never core's state)
core/         ─✗─ adapters/, wrappers   ← enforced by test/boundaries.test.ts
```

That last arrow is what makes a new client (or an orchestrator) cheap: core knows
nothing about any specific harness, so a client is a new consumer of the same API
rather than surgery.
