# 02 — API reference (interface B)

Everything a consumer touches. This is what `@dirijen/web` — and your scripts —
are built on. There is **no `server` key**: core opens no listeners.

```ts
import { createDirijen } from '@dirijen/core';           // the whole surface
import type { Session, Message, AttentionRequest } from '@dirijen/core';
```

The package exports three entrypoints:

| Import | For | Contents |
|---|---|---|
| `@dirijen/core` | clients | `createDirijen`, `runOnce`, `project`, all consumer types, `AGENT_EVENT_TYPES`, `CONTRACT_VERSION`, `formatOscStatus` |
| `@dirijen/core/adapter` | wrapper authors | `defineAdapter` + the whole `contract/` + a harness-neutral toolkit (`defineExecAdapter`, `replayMapLine`, `createCtx`, `get`/`str`/`num`, typed errors, capability helpers) |
| `@dirijen/core/contract` | the same types, no helper | `contract/` only |

`@dirijen/core/adapter` has no runtime, no sessions and no harness. Every wrapper
imports only this, so no wrapper can depend on a private hook another could not
use.

---

## `createDirijen(options?)`

Composition root. Returns a `Dirijen`. **Core registers no adapter of its own**:
every harness arrives through a wrapper passed in here.

```ts
const dirijen = await createDirijen({
  adapterSpecs: [claudeSpec],                   // exec wrappers, built with core's ctx
  adapters: [createAgyAdapter()],               // any other wrapper, already built
  stateDir: '/var/lib/dirijen',                 // sessions + event log persist here
  policyFile: './dirijen-policy.ts',          // applied to every session
  statusOsc: true,                              // emit OSC 7501 on stdout
  interactive: true,                            // a human (or policy) can answer
  strict: true,                                 // illegal FSM transitions throw
  onNoAnswer: 'deny',                           // default when nobody answers
  env: { /* extra env for every harness process */ },
});
```

| Option | Default | Meaning |
|---|---|---|
| `adapterSpecs` | `[]` | Exec specs (NDJSON over stdio); core builds them with its own context. |
| `adapters` | `[]` | Already-constructed `AgentAdapter`s: an ACP wrapper, a `defineAdapter` wrapper, a test fake. |
| `stateDir` | `~/.config/dirijen` | Where state and the log persist. **One runtime per `stateDir`** — see [07](./07-operations.md#2-persistence-and-locking). |
| `policyFile` | — | Loaded at startup and applied to every session. |
| `statusOsc` | `false` | Emit OSC 7501 status lines on stdout. |
| `interactive` | `false` | **The honest switch.** `false` = nobody is reading: unanswered attention resolves at once via `onNoAnswer`. A UI sets `true`. |
| `strict` | `true` | Illegal lifecycle transitions throw (dev) instead of logging (prod). |
| `onNoAnswer` | `deny` | Default no-answer policy when a session does not set one. |
| `env` | — | Extra environment for every harness process. |

Call `await dirijen.close()` when done. It stops every running turn, kills each
process group, flushes state, and releases the `stateDir` lock.

---

## `dirijen.adapters`

```ts
await dirijen.adapters.list();                 // AdapterInfo[]
await dirijen.adapters.get('agy');             // AdapterInfo (throws ADAPTER_NOT_FOUND)
await dirijen.adapters.register(adapter);      // add one at runtime
await dirijen.adapters.models('agy');          // Model[]  — see 06
await dirijen.adapters.models('agy', { refresh: true });
```

`AdapterInfo` is the adapter's public description plus a live `probe`:

```ts
{
  id, name, homepage?, tier: 'T0' | 'T1' | 'T2',
  capabilities: { streaming, resume, mcp, images, selectModel?, commands?, fork?, modes?, cancel?, … },
  auth: { allowed, orchestratorConsumerOAuth, requiresUnmodifiedBinary },
  attention: { structured, kinds, outcomes, persistence, policyBinding, policyIntercept },
  models: { selectable: boolean, listable: boolean },
  permissions: { modes: PermissionMode[] },   // the autonomy modes it really offers
  probe: null | { installed: false; reason } | { installed: true; binary; version; auth },
  source: 'user',                             // core ships none
}
```

`probe` is a **value, not an exception**: "not installed" is a normal answer. Call
`get()` (not `list()`) to probe — `list()` is cheap and never spawns anything.
`list()` and `get()` are built by **one** mapper, so they cannot drift; they differ
only in that `get()` fills in `probe`.

`permissions.modes` is what may be passed as `CreateSession.permissionMode`. It is
derived from the adapter's own mapping (`spec.permissions.modes`), so a third-party
adapter exposes its real modes with no extra code:

```ts
const claude = await dirijen.adapters.get('claude');
claude.permissions.modes.map((m) => m.id);   // ['ask', 'accept-edits', 'plan', 'bypass']
```

`[]` means "this adapter declares no modes" — honest unknown, **not** "none". Offer
free text rather than inventing a vocabulary; core passes an unknown value through
unvalidated. The canonical ids live in one place (`ask`, `accept-edits`, `plan`,
`bypass`); a mode an adapter declares that we never anticipated is kept and named by
its id. `agy` and `opencode` report `[]` on purpose: neither has a mode our transport
can actually set, and advertising one would be a promise that fails at launch.

---

## `dirijen.workspaces`

The grouping / isolation boundary.

```ts
const ws = await dirijen.workspaces.create({ cwd: process.cwd(), name: 'api work' });
await dirijen.workspaces.list();
await dirijen.workspaces.get(ws.id);
```

A workspace is `{ id, name, cwd, createdAt }`. Sessions reference a workspace, and
`SessionFilter.workspaceId` filters by it. Sessions created without one get a
workspace made from `cwd`.

---

## `dirijen.sessions`

```ts
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn    = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
```

### `create(init: CreateSession)`

| Field | Meaning |
|---|---|
| `adapterId` | which harness |
| `cwd` | the working directory (its own isolation boundary) |
| `workspaceId?` | group under a workspace instead of making one |
| `model?` | the model to select (validated — see [06](./06-models.md)) |
| `permissionMode?` | one of the adapter's `permissions.modes` ids (see `dirijen.adapters` above) |
| `addDirs?` | extra directories the harness may read |
| `title?` | display title |
| `parentSessionId?` | lineage, recorded now, meaningful in v2 |
| `env?` | per-session environment |
| `onNoAnswer?` | `deny` \| `cancel` \| `defer` \| `allow_once`. **Required for an adapter that cannot ask** unless a policy exists — otherwise `POLICY_REQUIRED`. (`defer` with no policy is refused too: a deadlock dressed as a policy.) |

### `prompt(id, prompt, opts?) → Turn`

```ts
const turn = await dirijen.sessions.prompt(session.id, 'do the thing', {
  model: 'claude-opus-5-5',   // this turn only
  interactive: true,          // override the runtime default for this turn
  timeoutMs: 30_000,          // bound the wait
  signal: abortController.signal,
  await: true,                // default; false returns while the turn is still running
});
```

`Turn` is `{ id, sessionId, prompt, startedAt, completedAt, stopReason, text, model? }`.
`text` is the concatenated assistant text for that turn; `model` is what the turn
ran on (reported by the harness, else requested).

Throws `INVALID_STATE` if the session's state is not promptable, or the prompt is
empty; `MODEL_*` if the model is not applicable — **before** any state changes, so
a refused model never half-starts a turn.

`await: false` returns the `Turn` handle as soon as the turn is **running**, with
`completedAt: null`; the work continues and progress arrives on `dirijen.events`. It
is what a UI wants: a turn can wait minutes for a human, and an HTTP request must not.
Both values run the same turn, and validation is unaffected — a bad model or an empty
prompt still rejects *this call*, before anything starts.

### The rest

| Method | Notes |
|---|---|
| `get(id)` / `list(filter?)` | `list` sorts blocked first (`needingAttention`), then working, then the rest. |
| `setModel(id, model \| null)` | Select the model for **future** turns; `null` = harness default. Validated. See [06](./06-models.md). |
| `setMode(id, mode \| null)` | Change the autonomy mode for **future** turns; `null` = harness default. Gated by `capabilities.modes`. |
| `commands(id)` | The slash-command catalogue the harness advertised. A **replacement** list; `[]` means none (or not yet said). Gated by `capabilities.commands`. |
| `fork(id, init?)` | Branch: a NEW session seeded with `id`'s conversation. The parent is untouched. Gated by `capabilities.fork`. |
| `resumeLatest(filter?)` | Resume the most recently updated session matching `filter` — the `--continue` every one of these CLIs has. |
| `interrupt(id)` | Cancels the running turn. **Not a failure** — the turn ends `cancelled`. On a long-lived session the harness is asked to stop its own turn and the session survives. |
| `steer(id, text)` | Send text INTO the running turn. Refused when no turn is running, or the harness cannot steer. Recorded as a `steer.sent` event and a user block in the transcript. |
| `prompt(..., { onBusy })` | While a turn runs: `'reject'` (default, refuses), `'queue'` (runs after it, in order; a `prompt.queued` event reports the position), or `'steer'` (sends the text into the running turn). |
| `compact(id)` | Summarise the context between turns. Gated by `capabilities.compact`. Progress arrives as `compaction` events. |
| `rollback(id, turnId)` | Drop `turnId` and every later turn from the **transcript**. The log is append-only, so the events remain. Gated by `capabilities.rollback`; needs a live session. |
| `importNative(adapterId, nativeId, init)` | Adopt a harness session from `adapters.listNative(id, { cwd })` as a new session. Its next prompt resumes it. |
| `resume(id)` | Re-open the harness session; uses `resumeArgv` + the stored `nativeId`. |
| `close(id)` | Ends the session and kills its process group. |
| `messages(id, opts?)` | The transcript — see below. |
| `export(id, 'json' \| 'markdown')` | The transcript as JSON or Markdown. |
| `seen(id)` | Mark a finished session observed: `done → idle`. |

`Session` fields you will actually read:

```ts
{
  id, adapterId, workspaceId, parentSessionId, cwd, title?,
  state: HarnessState,                    // the lifecycle (see 05)
  nativeId: string | null,                // the harness's own id, for resume
  resumeArgv: string[] | null,
  model?: string,                         // SELECTED
  activeModel?: string,                   // what the harness REPORTED using
  permissionMode?, createdAt, updatedAt, lastSeq,
  pendingAttention: string[],             // ids still awaiting an answer
  seen: boolean,                          // `done` = finished and unobserved
  generation: number,                     // bumped on every (re)start
  error?: string,
  preAuthorized: boolean,
  onNoAnswer,
  preAuthorize: { allow: string[]; deny: string[] } | null,
}
```

### `messages()` — the transcript

`messages(id)` folds the ordered event log into `Message[]` — a **projection**,
not a second source of truth. `project(store.readLog())` reproduces it exactly, so
a UI reopens a thread without re-running the harness and the two cannot drift.

```ts
type MessageRole = 'user' | 'assistant' | 'tool' | 'system';
type Message = {
  id, sessionId,
  seq,                 // the event sequence this message was projected from
  at, role: MessageRole,
  blocks: Block[],
  attentionId?,        // links an attention block back to its request
  model?,              // assistant messages: the model that produced it
};
```

`Block` is a tagged union: `text`, `thinking`, `tool_call` (one block whose
`status` moves `pending → in_progress → ok | failed`), `attention`, `plan`,
`usage`, `error`. A tool call is **one** block whose status changes — that is the
difference between a readable thread and a dump.

---

## `dirijen.attention`

One event, one operation.

```ts
const pending = await dirijen.attention.list({ sessionId, pending: true });
await dirijen.attention.answer(session.id, requestId, generation, { type: 'selected', optionId: 'allow_once' });
```

`answer` returns an `Acceptance` **value**, never an exception:

```
'accepted' | 'already_answered' | 'stale_generation'
'unknown_request' | 'expired' | 'not_supported' | 'not_permitted'
```

Answers are **idempotent, generation-guarded, first-wins**. An agent can never
answer its own request. The full model is in
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md).

---

## `dirijen.policy`

```ts
await dirijen.policy.load('./dirijen-policy.json');
dirijen.policy.add([{ match: { command: 'git *' }, action: 'allow_once' }]);
await dirijen.policy.explain({ agent: 'claude', kind: 'permission', command: 'git status' });
// -> { action, rule: { source, index?, match? } | null, reason }
```

`explain()` answers **"why was this allowed?"** — which rule matched, or why
nothing did. Resolution is **most-restrictive-wins**, not first-match-wins, and
rules are deny-by-default. Format and the chaining guard are in
[05 §6](./05-lifecycle-and-attention.md#6-the-policy-engine).

---

## `dirijen.events`

```ts
for await (const item of dirijen.events.subscribe({ sessionId })) { /* StreamItem */ }
const past = await dirijen.events.history({ sessionId });   // replay the log
```

**`subscribe`** is one ordered `AsyncIterable` over *two* kinds of item. A
`StreamItem` is a tagged union discriminated by `stream`:

```ts
| { stream: 'agent';   seq; at; sessionId; adapterId; parentSessionId; event: AgentEvent }
| { stream: 'runtime'; seq; at; sessionId: string | null;               event: RuntimeEvent }
```

Both carry `seq` and `at`, so filtering and ordering are uniform. If a consumer
falls behind, the bus drops the **oldest** items and injects a `stream.lagged`
runtime event (`{ fromSeq, toSeq, missed }`) — a slow consumer sees *that it
missed data*, never a silent gap.

**`history`** replays the persisted log and returns the **same `StreamItem`s**
`subscribe` yields — the same filter, applied once, so backfill and live join with no
gap and no translation:

```ts
const backfill = await dirijen.events.history({ sessionId, since: lastSeq });
// then keep following: dirijen.events.subscribe({ sessionId, since: lastSeq })
```

Runtime items are included, which is the point: `session.created`,
`prompt.submitted` and `session.state` are in the log too, so a reconnecting client
rebuilds the **session**, not just the conversation (FR-9). `{ includeRuntime: false }`
asks for the harness events alone; `types` selects across **both** streams (naming
agent types is also what excludes runtime items).

For the flattened form a `RunResult` wants, use **`agentHistory`** — the same replay,
as `AgentEvent` plus provenance:

```ts
type DirijenEvent = AgentEvent & {
  seq: number; at: number; sessionId: string; adapterId: string; parentSessionId: string | null;
};
```

That is what a transcript is rebuilt from (FR-9).

### The runtime event types

Where the 13 `AgentEvent`s are what a **harness** emits, these 9 `RuntimeEvent`s
are the runtime's own bookkeeping. They arrive on the `runtime` stream of
`subscribe`, and `history()` replays them too (the store appends them next to the
agent events, so their order is faithful):

| Event | When |
|---|---|
| `session.created` | a session is created |
| `session.state` | any FSM transition (`{ sessionId, state, reason? }`) |
| `session.seen` | `seen()` was called |
| `session.closed` | the session closed |
| `prompt.submitted` | a turn started (`{ turnId, text, model? }`) |
| `session.model` | `setModel` changed the selection (`{ model: string \| null }`) |
| `session.mode` | `setMode` changed the autonomy mode (`{ permissionMode: string \| null }`) |
| `session.commands` | the command catalogue was (re)advertised (`{ commands: Command[] }`) |
| `attention.answered` | a request was answered |
| `attention.expired` | a request timed out |
| `stream.lagged` | the bus dropped items for a slow consumer |

---

## `runOnce(opts) → RunResult`

The one-shot convenience: create, prompt, collect, close.

```ts
const result = await runOnce({
  adapterSpecs: [claudeSpec],                   // runOnce opens its own runtime
  adapterId: 'claude',
  cwd: process.cwd(),
  prompt: 'summarize this repo',
  model: 'claude-opus-5-5',
  policyFile: './dirijen-policy.ts',
  onNoAnswer: 'deny',
});

result.text;       // assistant text
result.stopReason; // the harness's own stop reason
result.state;      // final state
result.messages;   // the transcript
result.events;     // the full runtime event log for the session
```

`runOnce` is `interactive: false`. Whether its prompts may be used on a given
harness's consumer OAuth is the caller's responsibility
([07 §5](./07-operations.md#5-compliance-footer)).

---

## Error codes

Errors are thrown for **programmer error or contract violation** only. "The human
denied it", "the request expired", "the harness has no such session" are *values*,
not exceptions.

| Code | Means | Has a `hint`? |
|---|---|---|
| `CONTRACT_MISMATCH` | the adapter's major contract version is unknown | ✅ |
| `ADAPTER_NOT_FOUND` | no adapter with that id | |
| `ADAPTER_INVALID` | a typed spec failed to load or validate (names the key) | ✅ |
| `SESSION_NOT_FOUND` / `WORKSPACE_NOT_FOUND` | no such id | |
| `INVALID_STATE` | the operation is illegal in the current state | ✅ |
| `POLICY_REQUIRED` | an adapter that cannot ask was launched with no policy | ✅ |
| `ATTENTION_INVALID` | a malformed request or answer | |
| `ADAPTER_FAILED` | the transport could not establish/continue a session | |
| `STATE_LOCKED` | another runtime already owns this `stateDir` | ✅ |
| `MODEL_UNSUPPORTED` | the adapter declares no way to select a model | ✅ |
| `MODEL_UNKNOWN` | not in the adapter's known model list (has suggestions) | ✅ |
| `MODEL_REJECTED` | the harness itself refused the model | |

Every error carries a `code` from the table above and an optional `hint` (the
"what to do instead" line). The error classes are not part of the public
entrypoint yet — branch on `code`:

```ts
try { await dirijen.sessions.setModel(id, 'typo'); }
catch (e) { if (e.code === 'MODEL_UNKNOWN') console.log(e.hint); }
```

---

## CLI

A thin dev/ops entrypoint — `node src/cli.ts <command>` (or the `dirijen` bin).

Core ships no harness, so name the wrappers to load: `--adapter <module>`
(repeatable) or `DIRIJEN_ADAPTERS=<module>,<module>`. A module is a package name or
a path; its **default export** is an adapter, an exec spec, or an array of them.

```bash
dirijen adapters --adapter @dirijen/adapter-claude --adapter ./my-wrapper.ts
DIRIJEN_ADAPTERS=@dirijen/adapter-codex dirijen run codex "hi"
```

```
dirijen adapters                     list adapters and whether they are installed
dirijen run <adapter> <prompt>       run one turn, print the reply
     --cwd <dir>  --model <m>  --permission <mode>  --json  --policy <file>
dirijen models <adapter>             list the models an adapter offers
     --refresh  --json
dirijen model <session> [<model>]    show, or select, a session's model
                                     (use 'default' to clear)
dirijen sessions                     list sessions, blocked ones first
dirijen read <id>                    print a session's transcript
dirijen attention                    list requests waiting for a human
dirijen answer <id> <req> <option>   answer a request by option id
dirijen conformance <adapter>        run the contract checks (C1–C18)
dirijen policy explain               show why an action would be allowed
     --agent <id> --kind <kind> --tool <t> --command <c>
```

Core opens no listeners. A UI is a client built on `@dirijen/core` (see `sample-web-client/`).
