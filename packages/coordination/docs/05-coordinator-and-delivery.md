# Coordinator, delivery and the coordination port

How a run stays alive when a chat goes away, how a message reaches an agent exactly
as often as it should, and the one typed surface to build your own orchestrator on.
For primitives and wiring see [01 — Architecture & primitives](./01-architecture-and-primitives.md).

## The coordinator is a seat

A **run** owns the work. The **coordinator** is a seat on the run, addressed as
`agent:<rootId>`, and a chat session only occupies it.

| Seat state | When | What keeps working |
|---|---|---|
| Attached | A session holds the seat | Everything |
| Detached | The session was **deleted** (`coordinator.detached` event) | Children keep running; mail for the seat waits in the inbox |
| Attached again | A person adopts the run into a session (`coordinator.adopted` event) | Held mail is delivered to the new occupant |

- A coordinator **turn error** never ends the seat; it records `participant.turn.failed`
  and leaves the run and every healthy child running.
- A session that is only **closed** keeps its seat, because a closed session can be resumed.
- Adopting is a **host API** (`participants.adopt`, web route `POST /api/coordination/runs/:rootId/adopt`),
  deliberately absent from the broker and every agent tool. Only a person can hand a run's
  spawn rights to a session. It refuses an occupied seat, a session that belongs to another run,
  and a run that is not active, and it rotates the lease so the old session's token is dead.

## Delivery

Mail is the source of truth; a wake is only a nudge to read it. Every message that wakes
its recipient carries a persisted state in `coord_messages`
(`delivery_state`, `delivery_attempts`, `next_attempt_at`, `delivered_at`):

`pending` → `sending` → `delivered` | `undeliverable`

- **At least once.** A wake that was in flight when the host stopped is sent again at boot
  (`reconcileOnBoot`). The wake text names the message id, so a repeat is recognisable.
  *Delivered* means "submitted to a turn", not "the agent acted on it".
- **Retry.** A failed send backs off 2 s, then 8 s; the third failure makes the message
  `undeliverable`. A busy recipient is queued, which is not a failure.
- **Undeliverable** (recipient failed, gone, or retries spent): a question or escalation is
  expired and the sender receives a notice naming the message id. Notices, answers and reports
  are never reported back, so a dead pair cannot loop.
- **Wake policy** (`policy/delivery.ts`):

| Message kind | Wakes the recipient |
|---|---|
| `question`, `escalation`, `answer`, `instruction` | Yes |
| `report`, settlement notice | Yes, unless the child set `wakeParentOnEvent: false` |
| `progress`, channel posts, other `notice` | No, inbox only |

- An answer wakes the asker. A participant whose turn ends with a question still open is
  parked in `waiting`, which holds no concurrency slot.
- A recipient blocked in `agent_wait`/`agent_ask` receives the message through that call,
  which marks it delivered and suppresses the wake.
- `waitForMessage` without `afterSeq` or `replyToId` returns **unread** mail only.
- Every settlement, including a child lost to a restart (`host_restarted`), mails the parent
  and runs `onSettled`.

## Outcomes

| Turn ending | Result |
|---|---|
| Fatal `error` event | `failed` |
| Non-fatal `error` event (`fatal: false`) | Ignored; the turn continues |
| `max_tokens`, `max_turn_requests` or `refusal` | `failed`, with the partial output kept in the report |
| Long answer | The report keeps the **end** (up to 2000 characters) |
| `onBusy: "steer"` on a harness that cannot steer | Falls back to queueing the same text |

## Rewrite hooks

`CoordHooksPort` gains three content hooks. They reword text only; they cannot change a
child's model, scopes, caps or cost tier.

| Hook | Rewrites | `cancel` |
|---|---|---|
| `beforeDispatch` | The first brief of a spawn | Stops the spawn |
| `beforeWake` | The text of a wake | Skips the wake; the mail stays in the inbox |
| `beforeSettle` | The settlement `summary` | n/a |

## `CoordinationPort`

The typed surface for orchestrators: `openRun`, `closeRun`, `spawn`, `send`, `ask`, `receive`,
`join`, `report`, and a compare-and-set `state`. A workflow is a plain async function over it.

- `createInProcessCoordination(service)` for hosts, tests and plugins in the same process.
- `createBrokerCoordination(client)` over the broker; the first call runs a version handshake
  (`coord.hello`) and fails loudly on a mismatch.
- `join` reads participant state first and uses events only as a wake-up, so a settlement that
  happened before the call is never missed.

See [`examples/review-fanout.ts`](../examples/review-fanout.ts) for a complete orchestrator.

### From a plugin

A plugin with the `coordination:drive` capability gets `ctx.coordinationDrive`. Each call is
bound to one run and acts as that run's coordinator, so a plugin spawns catalog **profiles**
(no model choice), runs under the coordinator's default caps and scopes, and always sends from
the run's own address. The capability is privileged: only trusted plugin sources may hold it.
