# 01 — Architecture & primitives

[`@dirijen/coordination`](../README.md) provides ten small, composable
coordination primitives (`P1`–`P10`) plus a run envelope (`runs.ts`) and
debounced wakeup digests (`parent-wake.ts`). Higher-level orchestration patterns
live in [`src/recipes/`](../src/recipes) and touch only public ports.

## Composition root (`CoordService`)

`createCoordService(opts)` in [`src/service.ts`](../src/service.ts) opens a
`CoordStore` (`openCoordStore`) and wires every primitive into a single service
handle:

```mermaid
flowchart LR
  S["CoordStore (SQLite coord_*)"]
  J["P3 Journal & Wait"]
  M["P2 Mailbox"]
  R["CoordRun Service"]
  ST["P10 StateStore (CAS)"]
  A["P5 Authority & Lease"]
  C["P9 Agent Catalog"]
  W["P6 Workspace Lease"]
  AT["P8 Attention Bridge"]
  WA["P7 Watch & Settle"]
  PW["ParentWake"]
  P["P1 Participant"]

  J --> S
  M --> S
  M --> J
  R --> S
  R --> J
  ST --> S
  ST --> J
  A --> S
  C --> S
  W --> S
  W --> J
  AT --> M
  AT --> J
  AT --> PW
  WA --> M
  WA --> J
  WA --> AT
  WA --> PW
  PW --> S
  P --> A
  P --> C
  P --> W
  P --> WA
  P --> PW
  P --> J
```

Key lifecycle helpers on `CoordService`:

- `reconcileOnBoot()` — rehydrates in-memory session token cache for active participants (`participants.rehydrateActiveTokens()`) and reconciles queued/waiting/active participants against live runtime sessions (`watch.reconcileOnBoot()`).
- `ensureOriginRun({ sessionId, cwd?, name?, allowWorkingSession? })` — attaches an existing chat session as the root coordinator of its own unique coordination run and caches its `DIRIJEN_AGENT_*` launch environment.
- `launchOverrideForSession(sessionId)` — supplies `{ env }` for a session managed by coordination so the runtime injects `DIRIJEN_AGENT_*` when spawning or resuming its harness process.
- `wakeForMessage(message)` — formats a structured `<coordination_wakeup>` prompt for a single question or escalation and queues it on the recipient session.
- `integrateWorkspace(participantId, opts)` — runs `beforeIntegrate` / `afterIntegrate` hooks, calls `workspace.integrate`, marks the lease integrated atomically (unless `dryRun` or `conflict`), appends `workspace.integrated` / `workspace.discarded`, and throws `WORKTREE_CONFLICT` on non-dry-run conflicts or `COMMIT_REJECTED` when a commit is refused.
- `markObserved(participantId, eventSeqs)` — suppresses redundant debounced wakeup lines for journal events the participant's session has already seen (bounded window of 256 seqs).
- `close()` — shuts down `participants`, `watch`, `parentWake`, `journal`, and `store` in order.

`ensureCoordinatorParticipant(service, opts)` ensures a virtual coordinator
row (and matching `coord_runs` row) exists for a `cwd` or explicit `rootId`.

## Branded IDs & addressing (`src/ids.ts`)

| Type | Format | Helper |
|---|---|---|
| `ParticipantId` | `p_<ts36>_<8hex>` | `newParticipantId()` |
| `MessageId` | `msg_<ts36>_<8hex>` | `newMessageId()` |
| `LeaseId` | `lse_<ts36>_<8hex>` | `newLeaseId()` |
| `WorkspaceId` | `ws_<ts36>_<8hex>` | `newWorkspaceId()` |
| `Address` (agent) | `agent:<ParticipantId>` | `participantAddress(id)` |
| `Address` (channel) | `channel:<slug>` | `channelAddress(slug)` (`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`) |

Use `isChannelAddress(address)` to distinguish pub/sub-style shared channels
from direct participant addresses.

## P1 — Participant & FSM (`src/participant.ts`, `src/participant/fsm.ts`)

A `Participant` binds a unique `ParticipantId` and `Address` to a Dirijen
`sessionId`, a run `rootId`, an optional `parentId`, a hierarchy `depth`, a
`role` (plus optional unique-per-root `name`), and an explicit target
`(profileId?, adapterId, model, effort?, costTier?)`.

### State machine

Transitions are table-driven in `PARTICIPANT_TRANSITIONS` and applied atomically
via `transitionParticipant(store, id, nextState, transform?, options?)` inside a
store transaction. Terminal states (`completed`, `failed`, `cancelled`) cannot
self-transition and may only re-enter `running` (e.g., when receiving a follow-up
turn).

```mermaid
stateDiagram-v2
  [*] --> queued
  [*] --> waiting: deferPrompt / attach
  [*] --> running: immediate spawn
  queued --> running
  queued --> cancelled
  running --> waiting
  running --> blocked
  running --> completed
  running --> failed
  running --> cancelled
  waiting --> running
  waiting --> blocked
  waiting --> completed
  waiting --> failed
  waiting --> cancelled
  blocked --> running
  blocked --> failed
  blocked --> cancelled
  completed --> running: follow-up prompt
  completed --> cancelled
  failed --> running: follow-up prompt
  failed --> cancelled
  cancelled --> running: follow-up prompt
```

Important slot helpers in `participant/fsm.ts`:

- `isTerminalParticipantState(state)` — `completed | failed | cancelled`.
- `isActiveSlotState(state)` — `running | blocked`.
- `isRootCoordinator(p)` — `role === 'coordinator' && parentId === null && rootId === id`.
- `isActiveWorkerSlot(p)` — `!isRootCoordinator(p) && isActiveSlotState(p.state)`. Root coordinators never consume worker concurrency slots.

### Spawning semantics

`spawn(input, callerClaims?)`:

1. **Ownership & root isolation:** Non-coordinator callers cannot spawn into a different `rootId` or spoof `parentId` (must be self or descendant).
2. **Idempotency:** If `idempotencyKey` already exists in `rootId`, returns the existing participant without creating a new session or worktree.
3. **Attenuation & budgets:** Applies `attenuateChildCaps` and `attenuateChildScopes`; checks `maxDepth`, `maxParticipants`, run `state === 'active'`, `deadlineAt`, `maxRunDurationMs`, and `maxTotalTurns`.
4. **Dependencies & inspection:** Validates `dependsOn` and `inspectParticipantIds` belong to the same `rootId`. Adding `inspectParticipantIds` automatically requests the `workspace-diff` scope (still intersected with parent scopes).
5. **Target resolution:** Calls `catalog.resolveSpawnTarget(...)` — never picks an ambient default model.
6. **Hooks:** Invokes `hooks.beforeSpawn` (can cancel with `UNAUTHORISED`) and `hooks.afterSpawn`.
7. **Workspace & lease:** Creates an optional isolated/readonly worktree (P6), issues an attenuated lease (P5), sanitizes child env (`sanitizeChildEnv`), and creates a Dirijen session with `onNoAnswer: 'deny'` and `addDirs: [input.cwd]` when isolated.
8. **Queueing vs immediate dispatch:**
   - `deferPrompt: true` -> starts in `waiting`, `turnCount: 0`, no Turn 1 dispatched.
   - Active worker slots `>= maxConcurrent` or any unmet `dependsOn` -> starts in `queued` with its brief persisted in `queued_brief_json`.
   - Otherwise -> starts in `running`, dispatches the `[Dirijen Agent]` envelope asynchronously, arms timeout, and emits `participant.spawned` + `participant.prompted`.
9. **Rollback on error:** Cleans up any created session, revokes the issued lease, and discards any created worktree if spawn throws before commit.

### Queue & dependency promotion

`promoteNextQueued(rootId)` runs inside a store transaction whenever a slot
frees or on boot:

- Fails or cancels queued participants whose `dependsOn` contains a `failed` / `cancelled` dependency (unless `onDepFailure === 'run_anyway'`), cascading termination events and waking parents.
- Promotes queued participants whose dependencies are all terminal while `activeCount < maxConcurrent`, persists `turnCount + 1`, clears `queued_brief_json`, and dispatches their stored brief.

## P2 — Mailbox (`src/mailbox.ts`)

Durable address-to-address and channel messaging with reply correlation.

- **Kinds:** `instruction`, `question`, `answer`, `progress`, `report`, `escalation`, `notice`.
- **Statuses:** `pending`, `delivered`, `answered`, `expired`.
- **Validation:** Non-empty sender/recipient/body, no NUL bytes, max body/answer/detail size **`MAX_MESSAGE_BYTES` = 64 KiB**.
- **Safety cap:** Hard fallback storage guard at `DEFAULT_COORD_CAPS.maxMessagesPerRoot * 10` (2,000 messages) per root inside `mailbox.send`.
- **Idempotency:** Optional `idempotencyKey` scoped to `rootId` deduplicates retries inside a transaction.
- **Channel posts:** Sending to `channel:<slug>` emits both `message.sent` and `message.channel`.
- **Questions:** Sending `kind: 'question'` emits both `message.sent` and `message.question` (an interrupt event).
- **CAS reply:** `reply(messageId, { answer, detail?, from? })` only succeeds for `question` or `escalation` in `pending` / `delivered` state via an atomic SQL conditional update (`answerQuestion`). First answer wins; inserts an `answer` message with `replyToId`, emits `message.sent` + `message.answered`.
- **Inbox delivery marking:** `inbox({ markDelivered: true })` transitions `pending` non-ask messages to `delivered` (`question` and `escalation` remain `pending` until answered or expired).
- **Zero-polling wait:** `waitForMessage` checks existing rows first, then blocks on `journal.wait` for `message.sent` addressed to `to` (looping on non-matching filters until `timeoutMs` or `signal`).
- **Expiration:** `expire(messageId)` marks pending/delivered `question` or `escalation` messages `expired` and emits `message.expired`.

## P3 — Journal & Wait (`src/journal.ts`, `src/events.ts`)

Append-only ordered event stream persisted in `coord_events` with strictly
increasing `seq`.

### Event types

`EventTypeRegistry` validates event types via `assertEventType(type)`:
registered core events (`COORD_CORE_EVENTS`) are accepted verbatim, and any
registered namespace accepts `<namespace>.<non-empty-suffix>` events. The
default registry (and fresh registries created by the service) is seeded with
the 26 core events and the `recipe` namespace (`RECIPE_EVENT_PREFIX`, e.g.,
`recipe.workflow.step.completed`) for backward compatibility. Plugins add a
namespace with `service.eventTypes.registerNamespace('acme')` or inject a
registry via `createCoordService({ eventTypes })` / `createJournal({ eventTypes })`;
unknown/invalid types still throw `CoordError('INVALID_STATE', ...)`. Legacy
`isCoreEventType`, `isRecipeEventType`, and `assertEventType` helpers remain
bound to the default registry.

Core events (26 total):

- **Runs:** `run.created`, `run.updated`, `run.closed`, `run.budget` ([spend budgets](./06-spend-budgets.md))
- **Participants:** `participant.spawned`, `participant.prompted`, `participant.turn.started`, `participant.turn.completed`, `participant.turn.failed`, `participant.blocked`, `participant.settled`, `participant.cancelled`
- **Coordinator seat:** `coordinator.detached`, `coordinator.adopted`
- **Messages:** `message.sent`, `message.channel`, `message.question`, `message.answered`, `message.expired`
- **State store:** `state.updated`, `state.deleted`
- **Workspaces:** `workspace.created`, `workspace.integrated`, `workspace.discarded`
- **Attention:** `attention.escalated`, `attention.resolved`

`COORD_ASK_EVENT_TYPES` = `['message.question', 'attention.escalated']`.

### Replay-safe blocking wait

`wait(input)` works with zero polling:

1. Reads persisted events strictly after `input.afterSeq` (`replayWait`).
2. Evaluates barrier satisfaction:
   - Single subject or `mode: 'any'` (default): settles on the first matching event.
   - Multiple `subjectIds` with `mode: 'all'`: waits until every listed subject appears at least once.
   - Multiple `subjectIds` with `mode: { quorum: n }`: waits until at least `min(subjects.length, max(1, floor(n)))` distinct subjects appear.
   - `interruptTypes`: events of these types within `rootId` bypass `types` and `subjectId`/`subjectIds` filters and **always** settle the wait immediately.
3. If already settled (or `signal.aborted`), resolves synchronously without registering a waiter.
4. Otherwise registers an in-process waiter woken strictly from `append()` delivery notifications, `timeoutMs`, or `AbortSignal`. Calling `journal.close()` resolves all parked waiters with `settled: false`.

`notify()` drains queued deliveries sequentially so recursive subscribers
cannot reorder events or miss waiters.

## P7 — Watch & Settle (`src/watch.ts`)

Subscribes to `@dirijen/runtime`'s `dirijen.events.subscribe()` stream for all
managed participants:

- **Turn tracking:** Clears settle timer and buffers `text.delta` (up to 4,000 chars) on `prompt.submitted`, arms `turnTimeoutMs` timer, and tracks `prompt.queued` count.
- **Timeout pause/resume:** On `permission.request` (after verifying against `dirijen.attention.list({ pending: true })`, failing closed on lookup errors), pauses the turn timeout timer and delegates to `onAttentionRequested` (P8). When the last pending escalation resolves, resumes the remaining timeout budget.
- **Guarded implicit turn-end harvest:** After `turn.completed` and a debounce (`settleDelayMs`, default `250ms`), implicitly settles as `succeeded` (sending a `report` message to parent/root) **only** if:
  - not already terminal and `reportSource !== 'explicit_cli'`
  - not `blocked`, no pending questions/escalations, no queued prompts
  - runtime session is neither `starting`/`working`/`blocked` nor carrying `pendingAttention`
  - not a root coordinator, has no active children, and `autoSettle !== 'explicit_only'` (otherwise transitions to `waiting` and frees the slot).
- **Explicit reports:** `recordReport(...)` sets `reportSource: 'explicit_cli'`, which always beats implicit harvesting.
- **Failure & cancellation cascades:** `markFailed` expires pending asks, transitions to `failed`, emits `participant.turn.failed` + `participant.settled`, wakes parent, invokes `hooks.onSettled`, recursively cancels non-terminal descendants (`parent_failed`), and frees the concurrency slot.
- **Runtime `stream.lagged`:** Triggers debounced `runLagReconciliation()` (25ms) checking live session states and promoting queued workers.
- **Boot reconciliation (`reconcileOnBoot`):** Leaves `queued` and `waiting` participants healthy across restarts; marks non-root `running`/`blocked` participants whose session is missing or non-active as `failed` (`host_restarted`), expires their asks, and triggers slot promotion.

## P8 — Attention Bridge (`src/attention.ts`)

Maps runtime `AttentionRequest`s into mailbox `escalation` messages addressed to
`participant.parentId ?? participant.rootId`, transitioning the participant to
`blocked`.

- **Deduplicated body:** `composeEscalationBody(title, detail)` omits repeated title prefixes.
- **Delegation policy:** `DEFAULT_ESCALATION_DELEGATION_POLICY(request)` allows delegated agent replies for `question`, `plan`, and non-dangerous `permission` requests (`severity !== 'dangerous'`). Other kinds or permissions with any dangerous option carry `meta.delegatedAllowed = false`.
- **Bidirectional resolution:** `resolve(messageId, outcome)` calls `dirijen.attention.answer(sessionId, requestId, generation, outcome)` (throwing `INVALID_STATE` if not `'accepted'`), replies to the mailbox escalation with `attentionOutcomeSummary(outcome)`, returns the participant to `running` if no other pending escalations remain, and records `attention.resolved`. Runtime-side `attention.answered` / `attention.expired` events reconcile the mailbox symmetrically (first answer wins).

## P10 — Run Store / Blackboard (`src/state-store.ts`)

Root-scoped durable JSON key-value store (`coord_state`) supporting lock-free
optimistic Compare-And-Swap (CAS) across agents in the same run.

- **Limits:**
  - `MAX_STATE_KEY_LENGTH` = `256` chars (trimmed, no `\0`, `\r`, or `\n`)
  - `MAX_STATE_VALUE_BYTES` = `256 KiB` (JSON-serialized, no `\0`)
  - `MAX_STATE_ENTRIES_PER_ROOT` = `1000` keys
- **CAS semantics:** `put(rootId, key, value, { expectedVersion, updatedBy })` increments `version` monotonically (`1, 2, 3, ...`). Passing `expectedVersion: 0` requires the key not to exist (create-only claim); any mismatch throws `CoordError('VERSION_CONFLICT')`. `delete` supports the same `expectedVersion` check and returns `false` when missing.
- **Compact events:** Emits `state.updated` (`{ key, version, updatedBy }`) and `state.deleted` (`{ key, updatedBy }`) — values stay in `coord_state` rather than bloating the journal.
- **Hooks:** Wired to `beforeStateWrite`, `afterStateWrite`, `beforeStateDelete`, and `afterStateDelete`.

## Runs (`src/runs.ts`) & Parent Wakeups (`src/parent-wake.ts`)

- **`createRunService`:** Wraps every multi-agent execution in a `coord_runs` row with explicit `id` (`rootId`), `originSessionId`, `cwd`, optional `kind`/`title`/`meta`, `deadlineAt`, and `state` (`active | completed | failed | cancelled`). Creating a run also ensures its root coordinator participant exists in `waiting` state (`autoSettle: 'explicit_only'`). Closing a run as `cancelled` or `failed` (with `cancelActive !== false`) cancels all non-terminal children (queued first to prevent mid-shutdown promotion) and expires pending escalations. Closing also settles the run's coordinator record when no chat sits in it.
- **`createParentWake`:** Batches pending ask (`question` / `escalation`) and lifecycle wakeup lines per target participant over `wakeDebounceMs` (default `500ms`), checks relevance before flushing so already-answered asks are never sent, renders a `<coordination_wakeup>` block via `createDirijenBlockPrompt` (sanitizing `</` sequences), and queues it with `{ await: false, onBusy: 'queue' }`. Suppresses ask guidance for cancelled/failed participants and explicit-reported leaf workers with no active children.

## Extension hooks (`CoordHooksPort`)

Hosts (such as `@dirijen/web`) can pass a `CoordHooksPort` implementation to
`createCoordService({ hooks })` to intercept or observe coordination mutations:

| Hook pair | Trigger |
|---|---|
| `beforeSpawn` / `afterSpawn` | Before/after creating a participant (`before*` returning `{ cancel: true, reason? }` aborts with `UNAUTHORISED`) |
| `beforeMessage` / `afterMessage` | Before/after inserting a mailbox message |
| `beforeIntegrate` / `afterIntegrate` | Before/after integrating a workspace lease |
| `beforeCancel` / `afterCancel` | Before/after cancelling a participant |
| `beforeEscalate` | Before escalating a runtime `AttentionRequest` |
| `beforeRunCreate` / `afterRunCreate` / `onRunClosed` | Run envelope lifecycle |
| `beforeStateWrite` / `afterStateWrite` | P10 state store writes |
| `beforeStateDelete` / `afterStateDelete` | P10 state store deletes |
| `onSettled` | Fired when a participant reaches a terminal state (`explicit_cli`, `implicit_turn_end`, `error`, `timeout`, or `cancel`) |
