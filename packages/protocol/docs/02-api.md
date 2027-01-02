# 02 — API reference (interface B)

Everything a consumer touches. This is what `@dirijen/web` — and your scripts —
are built on. There is **no `server` key**: neither the protocol nor the runtime
opens listeners. The *types* below are this package's contract; the *engine*
that returns a `Dirijen` value (`createDirijen`) is `@dirijen/runtime`.

```ts
import { createDirijen } from '@dirijen/runtime';            // the engine
import type { Session, Message, AttentionRequest } from '@dirijen/protocol';
```

The package exports three entrypoints (listed alongside the companion runtime and platform packages):

| Import | For | Contents |
|---|---|---|
| `@dirijen/protocol` | clients | all consumer types (`Dirijen`, `Session`, `FileSystem`, …), `AGENT_EVENT_TYPES`, `AGENT_ID_EVENT_TYPES`, `ATTENTION_KINDS`, `ON_NO_ANSWER_VALUES`, `CONTRACT_VERSION`, `TOOL_OPERATIONS`, `ToolActivity`/`ToolContent`/`ToolMediaRef`, `isCommandName`, `validCommands`, `mergeMcpStatus`, `toAttentionOptionKind`, `toDirijenEvent`, `isDeltaStreamItem`/`isSameDeltaBlock`, `mergeToolActivity`, `carriesAgentId`/`isAgentIdEventType`, `parseMcpToolName`/`formatMcpToolName`, `PERMISSION_MODE_IDS`, `CanonicalPermissionModeId`, branded-id guards, typed errors, canonical pure helpers (`isRecord`, `parseJson`, `escapeRegex`, `fnv1a32`/`fnv1a32Hex`) |
| `@dirijen/protocol/adapter` | wrapper authors | `defineAdapter`, `AdapterDefinition`, `normalizeLaunchEnv`, `withLaunchEnv`, `withSyncedPwd`, the adapter contract types (except `api.ts`), the `AdapterCtx` interface + canonical `FileSystem` port, `FetchLike`, typed errors (`DirijenError`, `AdapterInvalidError`, `ModelError`), `PERMISSION_MODE_IDS`, canonical pure helpers |
| `@dirijen/protocol/prompt-block` | browser-safe consumers | Pure Dirijen prompt-block builder/parser and referenced-context formatter; zero imports |
| `@dirijen/platform` | hosts & wrappers | `createCtx`, `SqlDriver`/`SqlDatabase`, `createBunSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`, `MediaStorePort`/`createStateMediaStore`, JSON/git/workspace-fs helpers |
| `@dirijen/runtime` | hosts | `createDirijen`, `createDirijenReadOnly`, `project`, `redactSecrets`/`REDACTED`, `ingestToolEvent`, `mediaIdsFromStreamItem`, compiled-view helpers, `DirijenRuntimeOptions`, plus `@dirijen/platform` and `@dirijen/protocol/prompt-block` re-exports |

(`defineExecAdapter`, `replayMapLine`, and `get`/`str`/`num`/`obj` live in `@dirijen/exec`; `runOnce` and the `dirijen` CLI live in `@dirijen/cli`.)

`@dirijen/protocol/adapter` has no runtime, no sessions and no harness. Every wrapper
implements the same `AgentAdapter` contract, so no wrapper can depend on a private hook
another could not use.

---

## `createDirijen(options?)`

Composition root (`@dirijen/runtime`). Returns a `Dirijen`. **The runtime registers no adapter of its own**:
every harness arrives through an already-constructed `AgentAdapter` passed in `adapters`.

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';
import { createAgyAdapter } from '@dirijen/adapter-agy';

const dirijen = await createDirijen({
  adapters: [createClaudeAdapter(), createAgyAdapter()],
  stateDir: '/var/lib/dirijen',                 // sessions + event log persist here
  interactive: true,                            // a human (or policy) can answer
  strict: true,                                 // illegal FSM transitions throw
  onNoAnswer: 'deny',                           // default when nobody answers
  interruptGraceMs: 5000,                       // unwind grace period on interrupt
  env: { /* extra env for every harness process */ },
});
```

| Option | Default | Meaning |
|---|---|---|
| `adapters` | `[]` | Constructed `AgentAdapter`s (from `@dirijen/exec`'s `defineExecAdapter`, `@dirijen/acp`'s `defineAcpAdapter`, or `@dirijen/protocol/adapter`'s `defineAdapter`). |
| `stateDir` | `<home>/.dirijen` | Where state and the log persist (`DIRIJEN_STATE_DIR` overrides it and resolves relative to `cwd`; see `@dirijen/platform`'s `resolveStateDir`). **One runtime per `stateDir`** — see [07](./07-operations.md#2-persistence-and-locking). |
| `interactive` | `false` | **The honest switch.** `false` = nobody is reading: unanswered attention resolves at once via `onNoAnswer`. A UI sets `true`. |
| `strict` | `true` | Illegal lifecycle transitions throw (dev) instead of logging (prod). |
| `onNoAnswer` | `deny` | Default no-answer policy when a session does not set one. |
| `interruptGraceMs` | `5000` | How long an interrupted long-lived session gets to unwind before closing. |
| `env` | — | Extra environment for every harness process. |

Call `await dirijen.close()` when done. It stops every running turn, closes active
sessions/processes, flushes state, and releases the `stateDir` lock.

---

## `dirijen.adapters`

```ts
await dirijen.adapters.list();                      // AdapterInfo[]
await dirijen.adapters.get('agy');                  // AdapterInfo (throws ADAPTER_NOT_FOUND)
await dirijen.adapters.register(adapter);           // add one at runtime
await dirijen.adapters.unregister('agy');           // boolean (refuses while sessions are live, unless { force })
await dirijen.adapters.refresh('agy');              // re-probe and drop cached runtime state
await dirijen.adapters.models('agy');               // Model[]  — see 06
await dirijen.adapters.models('agy', { refresh: true });
await dirijen.adapters.login('codex');              // { ok, detail } (gated by capabilities.login)
await dirijen.adapters.listNative('claude', { cwd }); // NativeSessionInfo[] (gated by session.importable)
await dirijen.adapters.quota('claude');             // QuotaWindow[]; [] = cannot or did not report
await dirijen.adapters.commands('claude', { cwd }); // slash commands and skills, before a session exists
await dirijen.adapters.mcpServers('claude', { cwd });           // configured MCP servers
await dirijen.adapters.inspectIntegrations('claude', opts);     // are host skills/MCP servers installed?
await dirijen.adapters.installIntegration('claude', opts);      // persist one into the harness's config
```

`AdapterInfo` is the adapter's public description plus a live `probe`:

```ts
{
  id, name, homepage?, tier: 'T0' | 'T1' | 'T2',
  capabilities: {
    streaming, resume, mcp, images,
    selectModel?, commands?, fork?, modes?, cancel?,
    compact?, rollback?, config?, shell?, tasks?,
    structuredOutput?, effort?, login?,
  },
  auth: { allowed, orchestratorConsumerOAuth, requiresUnmodifiedBinary },
  attention: { structured, kinds, outcomes, persistence, policyBinding, policyIntercept },
  models: { selectable: boolean, listable: boolean },
  permissions: { modes: PermissionMode[] },   // the autonomy modes it really offers
  session: { longLived: boolean, importable: boolean, history: boolean },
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
its id. An adapter with no mode its transport can actually set reports `[]`, and each
wrapper's own spec declares its real mode mapping (for example `agy` and `opencode`
map `session/set_mode`).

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
| `model?` | the model to select (validated — see [06](./06-models.md)) |
| `permissionMode?` | one of the adapter's `permissions.modes` ids (see `dirijen.adapters` above) |
| `addDirs?` | extra directories the harness may read |
| `mcpServers?` | MCP servers for this session (gated by `capabilities.mcp`) |
| `title?` | display title |
| `parentSessionId?` | lineage, recorded now, meaningful in v2 |
| `env?` | per-session environment |
| `onNoAnswer?` | `deny` \| `cancel` \| `defer` \| `allow_once`. **Required for an adapter that cannot ask** unless a policy exists — otherwise `POLICY_REQUIRED`. (`defer` with no policy is refused too: a deadlock dressed as a policy.) |

### `prompt(id, prompt, opts?) → Turn`

```ts
const turn = await dirijen.sessions.prompt(session.id, 'do the thing', {
  model: 'claude-opus-5-5',   // this turn only
  interactive: true,          // override the runtime default for this turn
  timeoutMs: 30_000,          // bound this turn's attention waits (not the turn itself)
  signal: abortController.signal,
  await: true,                // default; false returns while the turn is still running
  onBusy: 'queue',            // 'reject' (default) | 'queue' | 'steer'
  effort: 'high',             // gated by capabilities.effort
  attachments: [],            // gated by capabilities.images
  outputSchema: { /* ... */ },// gated by capabilities.structuredOutput
});
```

`Turn` is `{ id, sessionId, prompt, startedAt, completedAt, stopReason, text, model?, structured? }`.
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
| `get(id)` / `list(filter?)` | `list` sorts by recency (`updatedAt` descending). Filter supports `adapterId`, `state`, `parentSessionId`, `needingAttention`. |
| `setModel(id, model \| null)` | Select the model for **future** turns; `null` = harness default. Validated. Clears the previous model's `activeModel`/`contextWindow`, seeds the new window from the adapter catalogue when known, and publishes any live `config`/`usage` events the harness reports on the switch. See [06](./06-models.md). |
| `setMode(id, mode \| null)` | Change the autonomy mode for **future** turns; `null` = harness default. Gated by `capabilities.modes`. |
| `setEffort(id, effort \| null)` | Select the thinking/effort level for **future** turns; `null` = harness default. Gated by `capabilities.effort`, validated against the levels the harness currently offers. |
| `setConfig(id, optionId, value)` | Change a harness configuration option (`string \| boolean`). Gated by `capabilities.config`. |
| `commands(id)` | The slash-command catalogue the harness advertised. A **replacement** list; `[]` means none (or not yet said). Gated by `capabilities.commands`. |
| `fork(id, init?)` | Branch: a NEW session seeded with `id`'s conversation. The parent is untouched. Gated by `capabilities.fork`. |
| `resumeLatest(filter?)` | Resume the most recently updated session matching `filter` — the `--continue` every one of these CLIs has. |
| `interrupt(id)` | Cancels the running turn. **Not a failure** — the turn ends `cancelled`. On a long-lived session the harness is asked to stop its own turn and the session survives. |
| `steer(id, text)` | Send text INTO the running turn. Refused when no turn is running, or the harness cannot steer. Recorded as a `steer.sent` event and a user block in the transcript. |
| `prompt(..., { onBusy })` | While a turn runs: `'reject'` (default, refuses), `'queue'` (runs after it, in order; a `prompt.queued` event reports the position), or `'steer'` (sends the text into the running turn). A queued prompt that cannot run is reported as `prompt.dropped`, and the ones behind it still run. The queue survives a restart only as that report: queued input is never replayed. |
| `compact(id)` | Summarise the context between turns. Gated by `capabilities.compact`. Progress arrives as `compaction` events, and it resolves with a `CompactionOutcome` (`status`, `tokensBefore?`, `tokensAfter?`, `message?`) so a caller can report "64k -> 18k" or the harness's reason for failing instead of guessing from the absence of an error. |
| `rollback(id, turnId)` | Drop `turnId` and every later turn from the **transcript**. Rollback removes no events; only [retention](./07-operations.md#a-bounded-log) does. Gated by `capabilities.rollback`; needs a live session. |
| `shell(id, command)` | Run a turn-less user shell command in the session (output arrives as tool events). Gated by `capabilities.shell`. |
| `stopTask(id, taskId)` | Stop a background task (gated by `capabilities.tasks`). When no live session can stop a still-`running` task and no turn is in flight, the task is instead marked cancelled in the transcript (with a notice) — its finish was lost, and core owns that reconciliation. |
| `importNative(adapterId, nativeId, init)` | Adopt a harness session from `adapters.listNative(id, { cwd })` as a new session (`adopted: true`). Its next prompt resumes it. |
| `nativeHistory(id, opts?)` | Page a session's native harness history newest-first (`{ cursor?, limit? }`). Any session with a `nativeId` may use it; an adopted session opens on it, and any session whose bounded core log has pruned its turns can fall back to it. Gated by `session.history`. |
| `resume(id)` | Re-open the harness session from its persisted `nativeId`. |
| `close(id)` | Ends the session and its process group. |
| `delete(id)` | Closes/stops the session and removes its persisted record. Its events stay in the log, within the [retention](./07-operations.md#a-bounded-log) budget shared by deleted sessions. |
| `messages(id, opts?)` | The transcript — see below. |
| `snapshot(id, opts?)` | Projected messages plus the newest retained `headSeq`, in one read. |
| `prepare(id, { warmup? })` | Load pre-turn metadata (commands, MCP servers, context window, optionally the live handshake). |
| `mcpServers(id, { refresh? })` | MCP servers discovered or live-reported for this session. |

### Search and recall

| Method | Notes |
|---|---|
| `search(query)` | Search past sessions by keyword or safe regex; ranked hits with pointers and snippets. |
| `view(id, opts?)` | Compile one session into a `full`, `brief`, `adaptive` or `transposed` view with stable line pointers. |
| `recall(id, opts?)` | A compact, budget-bounded digest of one session's transcript. |
| `resolvePointer(pointer, opts?)` | Resolve a line pointer, marking stale versions instead of guessing. |
| `recallPreview(id, opts?)` | Recall candidates for a draft query, without injecting anything. |
| `recallStats()` / `rebuildRecallIndex()` | Index diagnostics, and a rebuild of the derived index from the event log. |

`Session` fields you will actually read:

```ts
{
  id, adapterId, parentSessionId, cwd, title?,
  state: HarnessState,                    // the lifecycle (see 05)
  nativeId: string | null,                // the harness's own id, for resume
  adopted?: true,                         // true when imported via importNative
  forkFrom: string | null,                // parent nativeId until first turn runs
  mcpServers?, commands,
  model?: string,                         // SELECTED
  activeModel?: string,                   // what the harness REPORTED using
  permissionMode?, availableModes, modeCurrent?,
  effort?, activeEffort?, availableEfforts?, // SELECTED / REPORTED / LEARNED (per-model; absent = unlearned, [] = learned none)
  usage?: Usage,                          // LIVE: newest reported window reading
  configOptions?, suggestions?,
  createdAt, updatedAt, lastSeq,
  pendingAttention: string[],             // ids still awaiting an answer
  generation: number,                     // bumped on every (re)start
  error?: string,
  preAuthorized: boolean,
  onNoAnswer,
  preAuthorize: { allow: string[]; deny: string[] } | null,
}
```

### `messages()` — the transcript

`messages(id)` folds the ordered event log into `Message[]` — a **projection**,
not a second source of truth. `@dirijen/runtime`'s `project(store.readLog())` reproduces it exactly, so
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
  turnId?,             // the core turn this message belongs to
  agentId?,            // set on a subagent's own messages
};
```

`Block` is a tagged union of **13** variants: `text`, `thinking`, `tool_call` (one block
whose `status` moves `pending → in_progress → ok | failed | declined`), `diff`,
`subagent`, `task`, `compaction`, `notice`, `retry`, `attention`, `plan`, `usage`,
`error`. A tool call is **one** block whose status changes — that is the difference
between a readable thread and a dump.

`tool_call` blocks may carry the optional canonical `activity?: ToolActivity` (also
exported from `@dirijen/protocol`): `{ operation, label?, subject?, facts?, changes?,
content?, error?, nativeName? }`. `operation` is one of `read | write | edit | delete |
move | list | search | shell | fetch | web_search | plan | question | agent | media | mcp
| other`. Persisted media inside `content` is always a reference (`ToolMediaRef`:
`mediaId`, `mediaType`, `name?`, `width?`, `height?`, `bytes?`) — never inline base64
or a data URL. `mergeToolActivity(existing, patch)` merges partial events field-wise:
earlier facts/changes/content survive and a repeated fact label, file change, or
media id supersedes the previous entry in place. `parseMcpToolName` /
`formatMcpToolName` derive a human `server / tool` label from raw
`mcp__<server>__<tool>` or `mcp:<server>:<tool>` identifiers without a fixed
server/tool list. Old snapshots without `activity`
still decode; clients fall back to legacy heuristics until re-normalized.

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
dirijen.policy.add([{ match: { command: 'git *' }, action: 'allow_once' }]);
await dirijen.policy.explain({ agent: 'claude', kind: 'permission', command: 'git status' });
// -> { action, rule: { source, index?, match? } | null, reason }
```

`explain()` answers **"why was this allowed?"** — which rule matched, or why
nothing did. Resolution is **most-restrictive-wins**, not first-match-wins, and
rules are deny-by-default. Format and the chaining guard are in
[05 §6](./05-lifecycle-and-attention.md#6-the-policy-engine). (Loading a JSON
policy file from disk is handled by consumers via `readPolicyRules` in `@dirijen/cli`
or client-side routes, which pass parsed rules to `policy.add()`.)

---

## `dirijen.events`

```ts
for await (const item of dirijen.events.subscribe({ sessionId })) { /* StreamItem */ }
const past = await dirijen.events.history({ sessionId });   // replay the log
```

**`subscribe`** is one ordered `AsyncIterable` over *two* kinds of item. A
`StreamItem` is a tagged union discriminated by `stream`:

```ts
| { stream: 'agent';   seq; at; sessionId; adapterId; parentSessionId; turnId?; event: AgentEvent }
| { stream: 'runtime'; seq; at; sessionId: string | null;                      event: RuntimeEvent }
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
rebuild the **session**, not just the conversation (FR-9). `{ includeRuntime: false }`
asks for the harness events alone; `types` selects across **both** streams (naming
agent types is also what excludes runtime items).

For the flattened form a consumer wants, use **`agentHistory`** — the same replay,
as `AgentEvent` plus provenance:

```ts
type DirijenEvent = AgentEvent & {
  seq: number; at: number; sessionId: string; adapterId: string; parentSessionId: string | null; turnId?: string;
};
```

That is what a transcript is rebuilt from (FR-9).

`lastSeq(sessionId?)` returns the newest retained sequence.

### The runtime event types

Where the 29 `AgentEvent`s are what a **harness** emits, these `RuntimeEvent`s
are the runtime's own bookkeeping. They arrive on the `runtime` stream of
`subscribe`, and `history()` replays them too (the store appends them next to the
agent events, so their order is faithful):

| Event | When |
|---|---|
| `session.created` | a session is created |
| `session.state` | any FSM transition (`{ sessionId, state }`) |
| `session.closed` | the session closed |
| `session.deleted` | the session record was deleted |
| `prompt.submitted` | a turn started (`{ turnId, text, model? }`) |
| `prompt.queued` | a prompt queued behind a running turn (`{ text, position }`) |
| `prompt.dropped` | a queued prompt that will never run (`{ text, reason }`): its dispatch failed, its session closed, or the runtime stopped |
| `steer.sent` | text injected into a running turn (`{ turnId, text }`) |
| `session.rolledBack` | conversation rolled back to before `turnId` |
| `session.model` | `setModel` changed the selection (`{ model: string \| null }`) |
| `session.mode` | `setMode` changed the autonomy mode (`{ permissionMode: string \| null }`) |
| `session.effort` | `setEffort` changed the thinking/effort selection (`{ effort: string \| null }`) |
| `session.commands` | the command catalogue was (re)advertised (`{ commands: Command[] }`) |
| `session.mcpServers` | MCP server connection statuses changed (`{ servers: McpServerStatus[] }`) |
| `session.config` | a configuration option changed (`{ key, value }`) |
| `attention.answered` | a request was answered |
| `attention.expired` | a request timed out |
| `stream.lagged` | the bus dropped items for a slow consumer |
| `adapter.registered` | a harness adapter was registered at runtime |
| `adapter.unregistered` | a harness adapter was unregistered at runtime |
| `adapter.probed` | a harness adapter probe completed |

---

## Error codes

Errors are thrown for **programmer error or contract violation** only. "The human
denied it", "the request expired", "the harness has no such session" are *values*,
not exceptions. (`DirijenErrorCode` has 12 codes.)

| Code | Means | Has a `hint`? |
|---|---|---|
| `CONTRACT_MISMATCH` | the adapter's major contract version is unknown | ✅ |
| `ADAPTER_NOT_FOUND` | no adapter with that id | ✅ |
| `ADAPTER_INVALID` | an adapter/spec failed validation (names the key) | ✅ |
| `SESSION_NOT_FOUND` | no such session id | |
| `INVALID_STATE` | the operation is illegal in the current state | ✅ |
| `POLICY_REQUIRED` | an adapter that cannot ask was launched with no policy | ✅ |
| `ATTENTION_INVALID` | a malformed request or answer | |
| `ADAPTER_FAILED` | the transport could not establish/continue a session | |
| `STATE_LOCKED` | another runtime already owns this `stateDir` | ✅ |
| `MODEL_UNSUPPORTED` | the adapter declares no way to select a model | ✅ |
| `MODEL_UNKNOWN` | not in the adapter's known model list | |
| `MODEL_REJECTED` | the harness itself refused the model | |

Every error carries a `code` from the table above and an optional `hint`. Branch on
`code`:

```ts
try { await dirijen.sessions.setModel(id, 'typo'); }
catch (e) { if (e.code === 'MODEL_UNKNOWN') console.log(e.message); }
```

---

## CLI, `runOnce`, and Web UI

Core opens no listeners and ships no CLI. Those consumers live in dedicated
workspace packages built on `@dirijen/protocol`:

- **`@dirijen/cli`** (`packages/cli`): `runOnce(opts)`, `runConformance(dirijen, adapterId)`, and the
  `dirijen` CLI (`adapters`, `run`, `models`, `model`, `sessions`, `recall`, `read`,
  `mcp`, `attention`, `answer`, `agent`, `conformance`, `policy explain`). Load wrappers with `--adapter <module>`
  or `DIRIJEN_ADAPTERS=<module>,<module>`.
- **`@dirijen/web`** (`packages/web`): HTTP + SSE server (`dirijen-web`) and React chat UI.
