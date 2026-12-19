# `@dirijen/coordination`

> **Composable, harness-agnostic multi-agent coordination primitives.**
> Participants, durable mailboxes, an append-only journal with zero-polling waits,
> a single-writer broker, attenuated bearer leases, optional git worktrees,
> lifecycle watching, attention bridging, an agent catalog, and a CAS blackboard
> — sitting directly above `@dirijen/protocol` and `@dirijen/platform`.

High-level orchestration patterns (**orchestrator**, **council**, **workflow**,
**pair-review**, **blackboard swarm**, **map-reduce**) are small recipes
in [`src/recipes/`](./src/recipes) composed strictly from the public primitive
ports — not monolithic engines.

```mermaid
flowchart TD
  CLI["dirijen agent CLI / external clients"]
  CLI -->|"NDJSON over unix socket / named pipe / tcp (P4 Broker)"| SVC

  subgraph SVC["CoordService (createCoordService)"]
    direction TB
    P1["P1 Participant"] --> P5["P5 Authority & Lease"] --> P9["P9 Agent Catalog"]
    P2["P2 Mailbox"] --> P3["P3 Journal & Wait"] --> P10["P10 Run Store (CAS)"]
    P6["P6 Workspace"] --> P7["P7 Watch & Settle"] --> P8["P8 Attention Bridge"]
    META["CoordRun envelope · ParentWake · CoordHooksPort"]
  end

  SVC -->|"SqlDriver (@dirijen/platform)"| DB["dirijen.db (coord_* tables, WAL)"]
```

## Primitives at a glance

| Brick | Module | Responsibility |
|---|---|---|
| **P1 Participant** | [`src/participant.ts`](./src/participant.ts), [`src/participant-fsm.ts`](./src/participant-fsm.ts) | Addressable agent identities (`agent:<id>`) bound to Dirijen sessions, table-driven FSM, FIFO queue & DAG `dependsOn` promotion, idempotent spawn, and explicit `(adapterId, model, costTier)` resolution. |
| **P2 Mailbox** | [`src/mailbox.ts`](./src/mailbox.ts) | Durable address-to-address and channel messages (`instruction`, `question`, `answer`, `progress`, `report`, `escalation`, `notice`), 64 KiB body cap, idempotency keys, and CAS first-answer-wins `reply`. |
| **P3 Journal & Wait** | [`src/journal.ts`](./src/journal.ts), [`src/events.ts`](./src/events.ts) | Append-only ordered coordination events (`coord_events`) with replay-safe, zero-polling `wait` (`any`, `all`, `{ quorum }`), `interruptTypes`, and `subscribe`. |
| **P4 Broker & Host** | [`src/broker.ts`](./src/broker.ts), [`src/host.ts`](./src/host.ts) | Single-writer NDJSON-over-socket RPC server (`COORD_METHODS`, 31 methods, 1 MiB frame cap) and `0600` host discovery files (`coord-host.json`, `coord.token`, `coord.sock`). |
| **P5 Authority & Lease** | [`src/authority.ts`](./src/authority.ts) | `drj_coord_*` / `drj_agent_*` bearer tokens stored as SHA-256 hashes, 12 scopes, monotonic scope/cap/`maxCostTier` attenuation, multi-hop descendant verification, and child env sanitization. |
| **P6 Workspace Lease** | [`src/workspace.ts`](./src/workspace.ts) | Optional isolated or readonly git worktrees under `.dirijen/worktrees/<rootId>/<slug>`, dirty-parent propagation, stacking (`fromParticipantId`), base-relative `diff`, dry-run staging, and serialized `integrate`. |
| **P7 Watch & Settle** | [`src/watch.ts`](./src/watch.ts) | Runtime event subscription, lag reconciliation, per-turn timeout (paused while blocked), boot crash reconciliation, implicit turn-end harvesting, and parent/child failure cascading. |
| **P8 Attention Bridge** | [`src/attention.ts`](./src/attention.ts) | Translates runtime `AttentionRequest`s into mailbox `escalation`s with delegation policy gating (`DEFAULT_ESCALATION_DELEGATION_POLICY`) and bidirectional reconciliation. |
| **P9 Agent Catalog** | [`src/catalog.ts`](./src/catalog.ts) | Three-tier (`db < user < workspace`) declarative `(adapterId, model)` profiles with workspace cost-tier anti-downgrade protection, live adapter/model enrichment, and `CostTier` guardrails. |
| **P10 Run Store** | [`src/state-store.ts`](./src/state-store.ts) | Root-scoped durable JSON blackboard (`coord_state`) with monotonic version numbers, optimistic CAS (`expectedVersion`), size/count caps, and `state.updated` / `state.deleted` events. |
| **Runs & Wakeups** | [`src/runs.ts`](./src/runs.ts), [`src/parent-wake.ts`](./src/parent-wake.ts) | Explicit `coord_runs` envelopes isolating executions by `rootId` with deadlines, plus debounced structured wakeup digests (`<coordination_wakeup>`) for pending asks and settlements. |
| **Recipes** | [`src/recipes/`](./src/recipes) | `runOrchestrator`, `runCouncil`, `runWorkflow`, `runPairReview`, `runBlackboardSwarm`, and `runMapReduce`, composed solely over `RecipePorts`. |

## Quick start

`@dirijen/coordination` depends only on `@dirijen/protocol` and
`@dirijen/platform` and exports a single entrypoint (`@dirijen/coordination`).

### Embedded in-process service

```ts
import {
  createCoordService,
  ensureCoordinatorParticipant,
} from '@dirijen/coordination';

const coord = createCoordService({
  path: ':memory:', // or coordDbPath(stateDir) -> <stateDir>/dirijen.db
  // dirijen,       // optional @dirijen/runtime Dirijen instance for live sessions
  // stateDir,      // enables user-tier agent-catalog.json and DIRIJEN_STATE_DIR
  // hooks,         // optional CoordHooksPort lifecycle callbacks
});

await coord.reconcileOnBoot();

// Register a catalog profile (no hardcoded vendor names in the package)
await coord.catalog.upsert({
  id: 'coder-standard',
  title: 'Standard Coder',
  adapterId: 'adapter-a',
  model: 'model-std',
  costTier: 'standard',
  capabilities: ['implement', 'tests'],
  goodFor: 'feature implementation and unit tests',
  priority: 10,
  enabled: true,
});

// Run a composable recipe using only public ports
const root = ensureCoordinatorParticipant(coord, { cwd: '/workspace' });
await coord.state.put(root.id, 'plan:status', { phase: 'ready' });
const entry = await coord.state.get(root.id, 'plan:status');
console.log(entry?.version, entry?.value); // 1 { phase: 'ready' }

await coord.close();
```

### Exposing the single-writer broker

```ts
import { createCoordClient, createCoordService, startCoordHost } from '@dirijen/coordination';

const service = createCoordService({
  path: '/tmp/dirijen-state/dirijen.db',
  stateDir: '/tmp/dirijen-state',
});
await service.reconcileOnBoot();

const host = await startCoordHost({
  service,
  stateDir: '/tmp/dirijen-state',
  mode: 'daemon',
  cwd: '/workspace',
});

const client = createCoordClient({
  endpoint: host.descriptor.endpoint,
  transport: host.descriptor.transport,
  token: host.token,
});
const status = await client.call('coord.status', {});
console.log(status);

await host.close();
await service.close();
```

### Wait without polling

```ts
const head = await coord.journal.head();
const res = await coord.journal.wait({
  afterSeq: head,
  rootId: root.id,
  types: ['participant.settled'],
  subjectIds: [workerA.id, workerB.id],
  mode: 'all', // 'any' | 'all' | { quorum: n }
  interruptTypes: ['message.question', 'attention.escalated'],
  timeoutMs: 60_000,
});
```

## Design principles

- **Harness-agnostic:** Zero vendor harness names or model strings exist in `src/`. All targets are data in the Agent Catalog validated dynamically against `dirijen.adapters`.
- **Single source of truth for storage:** All coordination state lives in `coord_*` tables inside `<stateDir>/dirijen.db` via `@dirijen/platform`'s `SqlDriver` port in WAL mode (`0600` best-effort permissions).
- **Least privilege by construction:** Non-coordinator callers only see attenuated scopes and caps, cannot downgrade trusted catalog cost tiers, and receive sanitized child environments with `DIRIJEN_WEB_*` stripped.
- **Ports over concretions:** Recipes import only `RecipePorts` — no direct store, SQL, or socket access. Host extensions plug in via `CoordHooksPort`.

## Verification

Run from this package directory (`packages/coordination`):

```bash
bun run typecheck   # strict TypeScript check (tsconfig.strictest.json)
bun run test        # typecheck + unit & fast-check property tests
```

Or from the workspace root:

```bash
bun run check       # repo-wide lint, format, and typecheck
bun run test        # repo-wide builds, typechecks, and tests
```

Four `fast-check` property suites under [`test/`](./test) assert invariants for
monotonic authority attenuation, catalog cost/capability selection, journal
cursor/barrier replay & abort safety, and mailbox CAS first-answer-wins behavior.
`fast-check` is a **dev** dependency only.

## Documentation

| Doc | What is in it |
|---|---|
| [00 — Index](./docs/00-index.md) | Documentation map and complete `src/` module inventory. |
| [01 — Architecture & primitives](./docs/01-architecture-and-primitives.md) | `CoordService` wiring, `P1`–`P10` contracts, `participant-fsm.ts` state diagram, `runs.ts`, `events.ts`, `parent-wake.ts`, and `CoordHooksPort`. |
| [02 — Broker & security](./docs/02-broker-and-security.md) | P4 NDJSON wire protocol, host discovery files, all 31 `COORD_METHODS` and their scopes, P5 bearer leases, attenuation, `sanitizeChildEnv`, caps/ceilings, and `CoordErrorCode` mapping. |
| [03 — Storage, catalog & workspaces](./docs/03-storage-and-catalog.md) | SQLite `coord_*` schema (8 tables), `CoordStore` port, P9 3-tier Agent Catalog & live enrichment, and P6 git worktree lifecycle and integration strategies. |
| [04 — Recipes & testing](./docs/04-recipes-and-testing.md) | `RecipePorts` boundary, all 6 reference recipes, custom recipe guidance, test suite & `fast-check` invariants, and honest limitations. |

## Related packages

- [`@dirijen/protocol`](../protocol/README.md) — shared harness-agnostic contract (`Dirijen`, `AttentionRequest`, `AttentionOutcome`, `StreamItem`).
- [`@dirijen/platform`](../platform) — `SqlDriver` and OS bindings used by `openCoordStore`.
- [`@dirijen/cli`](../cli/README.md) — exposes `dirijen agent` commands talking to the P4 broker.
- [`@dirijen/web`](../web/README.md) — mounts `/api/coordination/*` HTTP/SSE routes and hosts the coordination UI.
