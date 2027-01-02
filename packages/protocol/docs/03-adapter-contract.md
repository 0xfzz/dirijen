# 03 — The adapter contract (interface A)

Interface A is **the only way a harness gets in**. `@dirijen/protocol` defines this port and
depends on nothing concrete; it **never** imports wrapper packages or transport
builders (`@dirijen/exec`, `@dirijen/acp`). That is the mechanical form of the rule
*"no vendor-specific logic in core."*

A PR that branches on `adapter.id` inside `@dirijen/protocol` or `@dirijen/runtime` is rejected in review — and by a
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
  onNoAnswer?: OnNoAnswer;     // where a decision landed
  usageProfile?: UsageProfile;

  probe(env?): Promise<ProbeResult>;

  run(opts: RunOptions): AsyncIterable<AgentEvent>;   // the baseline. Required.

  openSession?(opts: SessionLaunch): Promise<AgentSession>; // one long-lived session, reused across turns
  listNativeSessions?(opts): Promise<NativeSessionInfo[]>;  // the harness's own sessions, for import
  readNativeHistory?(opts: NativeHistoryRequest): Promise<NativeHistoryPage>; // newest-first past turns
  answer?(sessionId, requestId, generation, outcome): Promise<Acceptance>;
  steer?(sessionId, text: string): Promise<void>;           // process-per-turn fallback; a handle's steer wins
  /** Only meaningful when `capabilities.login`. */
  login?(opts?: { env?: Record<string, string>; signal?: AbortSignal }): Promise<{
    ok: boolean;
    detail: string;
  }>;
  models?(env?): Promise<Model[]>;
  /** The autonomy modes this harness offers; surfaces as AdapterInfo.permissions.modes. */
  permissionModes?(): PermissionMode[];
  /**
   * Statically declared thinking/effort levels; surfaces as AdapterInfo.effort.levels.
   * Only for fixed sets (a launch flag's documented values) — per-model levels are
   * learned per session from the thought config option and override this list.
   * A long-lived handle may also implement `setEffort(effort)` for live switches.
   */
  effortLevels?(): EffortLevel[];
  /** MCP servers and slash commands discoverable for a cwd, before any turn. */
  listMcpServers?(opts): Promise<McpServerStatus[]>;
  listCommands?(opts): Promise<Command[]>;
  /** Whether host-supplied skills or MCP servers are installed for this harness, and installing one. */
  inspectIntegrations?(opts): Promise<IntegrationStatus[]>;
  installIntegration?(opts): Promise<IntegrationStatus>;
  /** Pure: re-normalize a stored tool_call block so old sessions get current classification. */
  normalizeToolBlock?(block): ToolActivity | undefined;
}
```

(Cancelling is a property of the channel rather than a method on `AgentAdapter`: a
process-per-turn run is aborted via its `AbortSignal`, while a long-lived `AgentSession`
implements `interrupt()` and core waits `interruptGraceMs` before closing.)
A long-lived `AgentSession.setModel(model)` may return live `AgentEvent[]` the
harness reported on the switch — refreshed `config` options and a `usage` with
the new model's `contextWindow` — so core folds and publishes them immediately
instead of waiting for a turn.
`AgentSession.canSetMode(mode)` returns `false` when a mode switch needs a restart, so core
reopens the handle instead of calling `setMode`; `bootstrap()` returns the handshake facts
(commands, modes, options, model, MCP status) available before the first turn.

`run` is an **async generator**, not callbacks or an emitter — a caller consumes
harness output with `for await`, with backpressure and cancellation for free.
`EventEmitter` is banned in `@dirijen/protocol` (and tested).

`permissionModes()` is optional and usually **derived**: wrapper builders derive it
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
  fork?,                   // branch from `resume` instead of continuing in place
  mcpServers?,             // gated by capabilities.mcp
  attachments?,            // gated by capabilities.images
  outputSchema?,           // gated by capabilities.structuredOutput
  effort?,                 // gated by capabilities.effort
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
| `cancel?` | `interrupt()` sends the harness's own cancel request (if its wrapper's protocol has one) and lets it unwind, instead of only killing the tree |
| `compact?` | `sessions.compact()` can summarise context between turns |
| `rollback?` | `sessions.rollback()` can drop turns from the live conversation |
| `config?` | `sessions.setConfig()` can update advertised `configOptions` |
| `shell?` | `sessions.shell()` can run a turn-less shell command |
| `tasks?` | `sessions.stopTask()` can stop background tasks live (via the handle). Without it, a stranded task is only marked cancelled in the transcript — see the API doc. |
| `structuredOutput?` | `PromptOpts.outputSchema` can be enforced |
| `effort?` | a thinking/effort level can be applied — per turn (`PromptOpts.effort`) and as a session selection (`sessions.setEffort()`, carried into `RunOptions.effort` / the launch) |
| `login?` | `adapters.login()` exists |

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

## 2. The 29 frozen `AgentEvent` types

This is the whole vocabulary a harness speaks (`AGENT_EVENT_TYPES` in `src/contract/events.ts`).

| Event | Payload |
|---|---|
| `session.started` | `sessionId`, `cwd?`, `model?`, `availableModels?`, `modes?`, `native?` |
| `turn.started` | `turnId?` |
| `text.delta` | `text`, `agentId?` |
| `thinking.delta` | `text`, `agentId?` |
| `tool.call` | `id`, `name`, `input?`, `title?`, `kind?`, `locations?`, `activity?: ToolActivityInput`, `agentId?` |
| `tool.progress` | `id`, `output` |
| `tool.result` | `id`, `status: 'ok' \| 'failed' \| 'declined'`, `result?`, `title?`, `name?`, `input?`, `kind?`, `locations?`, `activity?: ToolActivityInput`, `agentId?` |
| `diff` | `toolId?`, `path`, `change?`, `unified?` |
| `subagent.started` | `agentId`, `parentToolId?`, `title?` |
| `subagent.finished` | `agentId`, `status` |
| `plan` | `id?`, `steps: PlanStep[]`, `title?` |
| `commands` | `commands: Command[]` — the catalogue, a **replacement** list |
| `session.info` | `sessionId?`, `title?` |
| `config` | `options: ConfigOption[]` — a **replacement** list |
| `mcp.servers` | `servers: McpServerStatus[]` — observed MCP server statuses |
| `suggestions` | `items: string[]` — a **replacement** list |
| `task.started` | `taskId`, `title?`, `kind?` |
| `task.updated` | `taskId`, `output?` |
| `task.finished` | `taskId`, `status` |
| `compaction` | `status: 'started' \| 'completed' \| 'failed'`, `tokensBefore?`, `tokensAfter?` |
| `permission.request` | `request: AttentionRequest` |
| `usage` | `inputTokens?`, `outputTokens?`, `cachedInputTokens?`, `cacheWriteTokens?`, `reasoningTokens?`, `contextTokens?`, `contextWindow?`, `costUsd?` |
| `state` | `state: HarnessState`, `reason?` |
| `turn.completed` | `stopReason`, `usage?`, `structured?` |
| `error` | `message`, `code?`, `fatal?`, `failureClass?` |
| `notice` | `level: 'info' \| 'warning'`, `message` |
| `retry` | `attempt`, `reason`, `willRetry` |
| `quota` | ONE billing window: `status`, `limitType?`, `windowSeconds?`, `usedPercent?` (0–100), `resetsAt?` (epoch ms) |
| `raw` | `transport: string`, `payload` |

`AGENT_EVENT_TYPES` is exported so a consumer (and wrapper fixture checks) can
check membership. `AGENT_ID_EVENT_TYPES` is the canonical list of event kinds whose
payload can carry `agentId`; `isAgentIdEventType(type)` and `carriesAgentId(event)`
let transports stamp a child agent's owner without keeping a second list.

Three of those events are **partial by design**, and all are folded rather than
appended:

- `usage` is a reading, not a total. Send only the fields this report knows; core
  merges them over the last reading and ignores absent ones, so a report never
  erases a figure an earlier one established. Send them as they arrive — a reading
  that only lands when the turn ends is a meter that never moves. A cancelled
  turn has no authoritative final reading: don't emit default/zero usage with its
  `turn.completed`, and core ignores that report even if an adapter does.
- `quota` is ONE window per event, merged by identity (`limitType` + `windowSeconds`):
  windows are independent facts, and within a window the same partial-report rule
  as `usage` applies. The session carries the merged readings on `Session.quota`.
- `compaction` is ONE story: a `started` frame, then a `completed` or `failed` one
  that lands on the same transcript block. A harness that never sends the closing
  frame leaves the block open, which is honest — the thread is still compacting.

### Canonical tool activity

`tool.call` and `tool.result` carry a harness-neutral `activity?: ToolActivityInput`
alongside the legacy raw fields. The persisted `activity: ToolActivity` is:

```
{ operation, label?, subject?, facts?, changes?, content?, error?, nativeName? }
```

- **One normalization point.** Adapter wrappers map native tool names/kinds/inputs/
  results through `ToolNormalizerSpec` from `@dirijen/harness-kit`; `normalizeToolEvent`
  attaches the canonical activity while keeping `kind`, `title`, `input`, and `result`
  for old clients and search. `@dirijen/exec` and `@dirijen/acp` run this automatically
  from the wrapper's `tools` spec. Unknown tools still get `{ operation: kind | 'other',
  subject, nativeName }`.
- **Partial merge.** `mergeToolActivity(existing, patch)` (protocol) merges fields
  field-wise across call/progress/result frames; an `other` fallback never erases a
  more specific earlier operation. `nativeName` is for debugging/plugins only.
- **Media is transient at the event boundary.** Image tool results use
  `content: [{ type: 'media', media: { mediaType, data, name? } }]`, where `data` is
  base64 or a `data:` URL. The runtime decodes, transcodes, cap-checks and
  content-addresses the bytes under `<stateDir>/media`, replaces the entry with
  `{ type: 'media', mediaId, mediaType, name?, width?, height?, bytes? }`, and redacts
  inline binary blobs from raw `input`/`result`/`output` before the event reaches the
  bus, SQLite log, SSE, or transcript projection. Persisted events/snapshots/exports
  never contain inline base64. Conformance C19's shared validator
  (`validateToolEventHygiene`, exported from `@dirijen/cli`) fails a
  tool event containing inline media or a malformed media reference.
- **Fallback is additive.** Old logs and third-party adapters without `activity` keep
  rendering through the legacy presenter; no breaking flag is required.

**Anything unmappable becomes `raw` — never dropped, never a crash.** That is C5,
and it is why an unknown event is a normal occurrence rather than a bug.

### `HarnessState`

```
starting · idle · working · blocked · cancelled · exited · errored · unknown
```

The 8 states and transitions are data in `packages/runtime/src/fsm.ts`; the model is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

---

## 3. Declaring an adapter in code: `defineAdapter`

For a T2 adapter, import from `@dirijen/protocol/adapter`:

```ts
import { defineAdapter } from '@dirijen/protocol/adapter';
import type { RunOptions, AgentEvent, ProbeResult } from '@dirijen/protocol/adapter';

export const exampleAdapter = defineAdapter({
  id: 'example',
  name: 'Example Harness',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  async probe(): Promise<ProbeResult> {
    return { installed: true, binary: 'example-agent', version: '0.0.1', auth: { state: 'unknown' } };
  },
  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    yield { type: 'session.started', sessionId: 's1', cwd: opts.cwd };
    yield { type: 'text.delta', text: opts.prompt };
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
});
```

`defineAdapter` **stamps the contract version** and fills the capability/attention
defaults (`tier: 'T2'`, `streaming: true`, `structured: false`, …), so an author
writes only what makes their harness different. Authoring mistakes throw a typed
`AdapterInvalidError` (`code: 'ADAPTER_INVALID'`, naming the field) **at import
time**, not at the first turn:

- `id` must be a lowercase slug (it is the binary name).
- `run` and `probe` are required at runtime (and `auth` is required by TypeScript).

This is the port every wrapper gets, and **every wrapper gets the same one**: core
ships none of its own, so no wrapper can depend on a private hook another could
not use. Proof: `packages/runtime/test/third-party-adapter.test.ts` runs an adapter from a
**separate package** that imports only `@dirijen/protocol/adapter`.

---

## 4. The three tiers

| Tier | How | Cost | Where it lives |
|---|---|---|---|
| **T0** | the harness speaks a standard protocol; the wrapper reuses a wrapper-side toolkit | ~20 lines | a wrapper package, e.g. `@dirijen/adapter-agy` on `@dirijen/acp` |
| **T1** | an **exec spec** built with `defineExecAdapter(spec)` from `@dirijen/exec` | ~40 lines of TypeScript | a wrapper package, passed in `adapters: [...]` |
| **T2** | a **TypeScript adapter** (`defineAdapter`) | real code | a wrapper package, passed in `adapters: [...]` |

Every tier lives **outside** core.

`@dirijen/exec` compiles a spec's `rules` into the **same mapper** (`replayMapLine`)
the live transport runs, so the tiers cannot diverge. See
[04 — Exec specs (T1)](./04-adapters.md) for the T1 reference.

---

## 5. Attention capabilities (the `AttentionBinding` transfer)

The port's hardest rule:

> **If the adapter cannot ask, core MUST resolve attention at launch via a declared
> policy. It MUST NOT emit a request it cannot deliver, and MUST NOT hang.**

`attention.structured === true` means a real request/response channel exists. When
it is `false`, the adapter declares `onNoAnswer` and is pre-authorised or denied —
spec validation and conformance C11 enforce the declaration, and wrapper fixtures cover
non-emission of `permission.request`.

```ts
interface AttentionBinding {
  canAsk: boolean;                 // attention.structured
  interactive: boolean;            // is anyone able to answer? (human OR policy)
  onRequest?: (draft) => Promise<AttentionOutcome>;  // the intercept channel, when canAsk
  preAuthorize?: { allow: string[]; deny: string[] }; // native allow/deny, when policyBinding
  onNoAnswer: OnNoAnswer;          // never hang
  timeoutMs?: number;
}
```

`attention.persistence` is `'none' | 'session' | 'project' | 'global'` — who
remembers an "always allow". **It is always the harness, never us.**

The full attention model (7 kinds, 8 outcomes, blocking vs turn-ending, the
generation guard) is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

---

## 6. Conformance: `@dirijen/cli`

> *A contract without tests drifts.*

`dirijen conformance --adapter <module>` (via `@dirijen/cli`, or
`bun ../cli/src/cli.ts conformance --adapter <module>`) runs a contract battery
against any adapter — spec or code. Checks that need a live harness report an
honest `skip`, never a silent pass: *a green tick that never ran is worse than an
honest gap.*

`packages/cli/src/conformance/suite.ts` checks **C1**, **C8**, **C11** and **C19** offline (and
reports `C2–C5, C9` and the `C12–C18` attention group as honest `skip`s pending a live harness
or the runtime suite), while `packages/runtime/test/attention.test.ts` and wrapper fixture suites
cover the rest:

| # | Check | Where it runs |
|---|---|---|
| **C1** | `probe()` resolves a binary and a parseable version | offline ✅ |
| C2 | `run()` emits `session.started` first, with a non-empty `sessionId` | live / fixture |
| C3 | exactly one `turn.completed` per turn, with a `stopReason` | live / fixture |
| C4 | every emitted event validates against `AGENT_EVENT_TYPES` (29 types) | conformance (skip offline) / wrapper fixtures |
| C5 | unmappable input becomes `raw` and does not throw | conformance (skip offline) / wrapper fixtures |
| C7 | `permissions` maps modes cleanly or returns `[]` | `packages/runtime/test/permissions.test.ts` & spec validation |
| **C8** | the `auth` footer is present and well-formed | conformance offline ✅ |
| C9 | a fixture replay produces **byte-identical** normalized output via `replayMapLine` | `packages/adapter-*/test/fixture-*.test.ts` |
| C10 | `--permission ask` with no answerer **denies rather than hangs** | live runs |
| **C11** | `structured === false` ⇒ a required `onNoAnswer` is declared (non-emission of `permission.request` is covered by wrapper fixtures) | conformance offline ✅ |
| C12–C18 | attention/lifecycle group: no-hang defaults (C12), `already_answered` (C13), `stale_generation` (C14), no self-answering (C15), `cancelled ≠ rejected` (C16), expiry (C17); reported as one skip group by the conformance runner | `packages/runtime/test/attention.test.ts` |
| **C19** | tool events carry canonical activity and no inline base64 / malformed media reference (`validateToolEventHygiene`) | conformance offline ✅ |

(Historical note: **C6** (`resumeArgv` shape) and the original **C18** (`--status-osc` /
`status-osc.ts`) were removed from the contract when `resumeArgv` and OSC emission left the
protocol; the runner keeps the `C12–C18` group label for the attention skip.)

**C9 is the anti-drift mechanism.** Record the harness's real output once, replay
it forever. The recordings live **with each wrapper** (`packages/adapter-*/test/fixtures/`)
and replay through `@dirijen/exec`'s `replayMapLine`, which is the same `compileRules`
the live exec transport uses.

---

## 7. The harness-agnosticism guarantee

Support for a harness lives in **its wrapper package**, and nowhere in the
protocol, runtime, platform, or `@dirijen/exec`. That is not a promise, it is these tests:

| Test | What it proves |
|---|---|
| **`packages/exec/test/agnostic.test.ts` A** | A harness with a *different envelope* (`kind` not `type`, nested `body`), a *different resume flag* (`--continue-with`), and *JSON-encoded stdin* runs correctly, declared **only** in the spec. |
| **`packages/exec/test/agnostic.test.ts` E** | A hand-written `AgentAdapter` (T2) registers and runs with no spec, producing the **same** normalized transcript. |
| **`packages/exec/test/agnostic.test.ts` C** | No code under `packages/protocol/src/`, `packages/runtime/src/`, `packages/exec/src/`, `packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`, or `packages/runtime/test/` may name a harness. Walks the **TypeScript AST**, so identifiers (`isClaude`), template parts and folded concatenation (`'cla' + 'ude'`) are caught. |
| **`packages/exec/test/agnostic.test.ts` C1** | Not even a **comment** in those 8 directories may name a harness. |
| **`packages/protocol/test/purity.test.ts`** | `protocol/src/` has no `node:*`/`bun:*`/package imports, no side-effect globals, no stateful classes outside `errors.ts`, and no `EventEmitter`/`any` in `contract/`; it typechecks with `"types": []`. |
| **`packages/runtime/test/boundaries.test.ts`** | The runtime never imports wrappers or `@dirijen/exec` / `@dirijen/acp` / `@dirijen/cli`; the protocol has zero dependencies, `platform` depends on `@dirijen/protocol` at the workspace level (and lazy `@napi-rs/canvas` for image transcoding), `runtime` depends on `@dirijen/protocol` + `@dirijen/platform` (plus `effect`/`valibot`), and wrappers/toolkits never depend on or import `@dirijen/runtime` in `src/`. |
| **`packages/runtime/test/third-party-adapter.test.ts`** | An adapter in a **separate package** imports only `@dirijen/protocol/adapter` and runs unchanged. |

Audited result:

```
harness names in generic code:        (none)
hardcoded CLI flags in generic code:  (none)
```

All of `packages/protocol/src/`, `packages/runtime/src/`, `packages/exec/src/`,
`packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`,
and `packages/runtime/test/` is generic. A harness name
may appear **only** in its wrapper's package.

### The boundary rule

```
wrappers             ─▶ @dirijen/protocol/adapter  (plus optional @dirijen/platform, @dirijen/harness-kit, @dirijen/exec, @dirijen/acp)
runtime              ─▶ @dirijen/protocol, @dirijen/platform
protocol             ─✗─ node:*, bun:*, any package import  ← packages/protocol/test/purity.test.ts
runtime              ─✗─ wrappers, @dirijen/exec, @dirijen/acp  ← packages/runtime/test/boundaries.test.ts
```

That last arrow is what makes a new client (or an orchestrator) cheap: the protocol
and runtime know nothing about any specific harness, so a client is a new consumer
of the same API rather than surgery.
