# `@dirijen/coordination`

> **Composable, harness-agnostic multi-agent coordination primitives.**
> Participants, durable mailboxes, an append-only journal with zero-polling waits,
> a single-writer broker, attenuated bearer leases, optional git worktrees,
> lifecycle watching, attention bridging, an agent catalog, and a CAS blackboard
> — sitting directly above `@dirijen/protocol` and `@dirijen/platform`.

High-level coordination patterns (**council**, **workflow**, **pair-review**,
**map-reduce**) are small built-in recipes in [`src/recipes/`](./src/recipes)
composed strictly from the public primitive ports — not monolithic engines.
Explicit `@recipe:<id>` mentions also load custom `user`/`workspace` recipes
through the tier-aware `RecipeRegistry` (`builtin < plugin < user < workspace`).

```mermaid
flowchart TD
  CLI["dirijen agent CLI / dirijen mcp / external clients"]
  CLI -->|"NDJSON over unix socket / named pipe / tcp (P4 Broker)"| SVC
  BRIDGE["Loopback MCP bridge (127.0.0.1:0)"] -->|"per-session bearer tokens"| SVC

  subgraph SVC["CoordService (createCoordService)"]
    direction TB
    P1["P1 Participant"] --> P5["P5 Authority & Lease"] --> P9["P9 Agent Catalog"]
    P2["P2 Mailbox"] --> P3["P3 Journal & Wait"] --> P10["P10 Run Store (CAS)"]
    P6["P6 Workspace"] --> P7["P7 Watch & Settle"] --> P8["P8 Attention Bridge"]
    META["CoordRun envelope · ParentWake · CoordHooksPort · Recipe guardrails"]
  end

  SVC -->|"SqlDriver (@dirijen/platform)"| DB["dirijen.db (coord_* tables, WAL)"]
```

## Primitives at a glance

| Brick | Module | Responsibility |
|---|---|---|
| **P1 Participant** | [`src/participant.ts`](./src/participant.ts), [`src/participant/fsm.ts`](./src/participant/fsm.ts) | Addressable agent identities (`agent:<id>`) bound to Dirijen sessions, table-driven FSM, FIFO queue & DAG `dependsOn` promotion, idempotent spawn, and explicit `(adapterId, model, costTier)` resolution. |
| **P2 Mailbox** | [`src/mailbox.ts`](./src/mailbox.ts) | Durable address-to-address and channel messages (`instruction`, `question`, `answer`, `progress`, `report`, `escalation`, `notice`), 64 KiB body cap (configurable), idempotency keys, and CAS first-answer-wins `reply`. |
| **P3 Journal & Wait** | [`src/journal.ts`](./src/journal.ts), [`src/events.ts`](./src/events.ts) | Append-only ordered coordination events (`coord_events`) validated by an injectable `EventTypeRegistry` (default core vocabulary + registered namespaces, backward-compatible `recipe.*`), replay-safe zero-polling `wait` (`any`, `all`, `{ quorum }`), `interruptTypes`, and `subscribe`. Retention/prune interval are options (default 10,000 / 1,000). |
| **P4 Broker & Host** | [`src/broker.ts`](./src/broker.ts), [`src/host.ts`](./src/host.ts) | Single-writer NDJSON-over-socket RPC server (injectable `MethodRegistry` seeded with 32 built-in methods plus plugin namespaces; legacy `COORD_METHODS` snapshot; configurable frame/concurrency/backlog caps, defaults 1 MiB / 32 active / 32 pending) and `0600` host discovery files (`coord-host.json`, `coord.token`, `coord.sock`; configurable socket path cap/hash length). Startup uses an atomic lockfile election with live-host/stale-lock handling and DC-8 web-vs-daemon precedence (web fails closed with `dirijen agent daemon --stop`; secondary daemons reuse the existing host). |
| **P5 Authority & Lease** | [`src/authority.ts`](./src/authority.ts) | `drj_coord_*` / `drj_agent_*` bearer tokens stored as SHA-256 hashes, 12 scopes, monotonic scope/cap/`maxCostTier` attenuation, multi-hop descendant verification, and child env sanitization. |
| **P6 Workspace Lease** | [`src/workspace.ts`](./src/workspace.ts) | Optional isolated or readonly git worktrees under `.ansambel/worktrees/<rootSlug>/<slug>` (`WORKSPACE_DIR_NAME`), guarded by a cross-process repository lock: operator-approved provisioning from `.dirijen/worktree.json`, dirty-parent propagation, stacking, base-relative `diff`, dry-run staging, and `integrate` under your git identity, signing and hooks. See [workspaces](./docs/03-storage-and-catalog.md#p6--workspace-lease-srcworkspacets-srcworkspace). |
| **P7 Watch & Settle** | [`src/watch.ts`](./src/watch.ts) | Runtime event subscription, lag reconciliation, per-turn timeout (paused while blocked), boot crash reconciliation, implicit turn-end harvesting, and parent/child failure cascading. Named `WatchLimits` (text buffer, lag debounce, iterator cleanup, summary cap, attention lookback) are overridable. |
| **P8 Attention Bridge** | [`src/attention.ts`](./src/attention.ts) | Translates runtime `AttentionRequest`s into mailbox `escalation`s with delegation policy gating (`DEFAULT_ESCALATION_DELEGATION_POLICY`) and bidirectional reconciliation; detail length and resolved-lookback caps are options (defaults 1000 / 200). |
| **P9 Agent Catalog** | [`src/catalog.ts`](./src/catalog.ts), [`src/catalog/tiers.ts`](./src/catalog/tiers.ts) | Declarative `CatalogTierRegistry` seeded with `db < user < workspace` tiers (plugin-addable file tiers are data-only) for `(adapterId, model)` profiles with trusted-tier cost anti-downgrade protection, live adapter/model enrichment, and `CostTier` guardrails. |
| **P10 Run Store** | [`src/state-store.ts`](./src/state-store.ts) | Root-scoped durable JSON blackboard (`coord_state`) with monotonic version numbers, optimistic CAS (`expectedVersion`), configurable size/count caps (default key 256, value 256 KiB, entries 1000), and `state.updated` / `state.deleted` events. |
| **Runs & Wakeups** | [`src/runs.ts`](./src/runs.ts), [`src/parent-wake.ts`](./src/parent-wake.ts), [`src/recipes/guidance.ts`](./src/recipes/guidance.ts) | Explicit `coord_runs` envelopes isolating executions by `rootId` with deadlines. Recipe guardrails validate recipe id/version/phases/meta arguments, persist canonical `recipe:<runId>:meta`, and return actionable `nextStep`/`requiredTool`/`skillUri` errors while existing caps/catalog/CAS/worktrees/deadlines stay enforced. Debounced structured wakeup digests (`<coordination_wakeup>`) cover pending asks and settlements with configurable debounce, summary, observed-window, and buffer caps. |
| **Delegation** | [`src/delegation/`](./src/delegation) | One chat hands a task to a chat that already exists, with no run or participant: `planned → submitted → working → input_required → completed/failed/canceled/rejected`. A person names the target; the source chat's agent writes the brief and hands it over with `delegations.handover`. The brief is an ordinary prompt sent when the target is idle, and the result is that turn's final reply, so any harness can do the task. See [delegation](./docs/07-delegation.md). |
| **Spend budgets** | [`src/budget/`](./src/budget) | Operator-set token and cost limits per run root, fed by adapter usage events; at the limit no new agent or turn starts. See [spend budgets](./docs/06-spend-budgets.md). |
| **Recipes** | [`src/recipes/`](./src/recipes) | `runCouncil`, `runWorkflow`, `runPairReview`, and `runMapReduce`, composed solely over `RecipePorts`, plus `createRecipeRegistry` for folder-per-recipe custom recipes (`SKILL.md` + optional `recipe.json`). Default deadlines come from `@dirijen/platform/timeouts` (`DEFAULT_RECIPE_TIMEOUTS`); every recipe accepts `timeoutMs`, an absolute `deadlineAt`, and an injected `now` clock. |

## Quick start

`@dirijen/coordination` composes its primitives over `@dirijen/protocol`,
`@dirijen/platform`, and `@dirijen/runtime` (for live session and catalog
enrichment), plus the generic `effect`/`valibot` libraries, and exports a single
entrypoint (`@dirijen/coordination`). Canonical state-root/env constants
(`STATE_DIR_NAME`, `WORKSPACE_DIR_NAME`, `STATE_DIR_ENV_KEY`) are consumed from
`@dirijen/platform/config`: global config/state lives under `<stateDir>` (`<home>/.dirijen`),
while workspace/cwd artifacts (worktrees, staging, workspace `agent-catalog.json`)
live under `<cwd>/.ansambel`.

### Configuration knobs

- `createCoordService(opts)` accepts storage overrides (`path`, `db`, `driver`,
  `retainEvents`), optional `dirijen`, `stateDir`, `hooks`, and port overrides
  (`workspace`, `attention`), `usageProfiles` for [spend budgets](./docs/06-spend-budgets.md), plus layout/limit tuning: `workspaceConfig`,
  `watchLimits`, `parentWakeOptions`, `stateLimits`, `maxNameAttempts`,
  `settleDelayMs`, `wakeDebounceMs`, `clock`, `now`, `env`, `cwd`, `fs`, and `git`.
- Injectable registries `eventTypes`, `methods`, and `catalogTiers` replace or extend
  the seeded `EventTypeRegistry`, `MethodRegistry`, and `CatalogTierRegistry`.
- Named defaults are exported: `DEFAULT_WORKSPACE_CONFIG`, `resolveWorkspaceConfig`,
  `COORD_BRANCH_PREFIX`, `COORD_READONLY_BRANCH_PREFIX`, `DEFAULT_SEEDED_SKILL_REL` (`null`),
  `DEFAULT_WATCH_LIMITS`, `resolveWatchLimits`, `DEFAULT_SETTLE_DELAY_MS`,
  `DEFAULT_WAKE_DEBOUNCE_MS`, `DEFAULT_MAX_SUMMARY_CHARS`,
  `DEFAULT_MAX_OBSERVED_EVENTS`, `DEFAULT_MAX_WAKE_BUFFER_ITEMS`,
  `DEFAULT_ATTENTION_DETAIL_MAX_CHARS`, `DEFAULT_ATTENTION_RESOLVED_LOOKBACK`,
  `DEFAULT_PING_TIMEOUT_MS`, `DEFAULT_MAX_SOCKET_PATH_BYTES`,
  `DEFAULT_SOCKET_HASH_LENGTH`, `DEFAULT_COORD_EVENT_RETENTION`,
  `DEFAULT_EVENT_PRUNE_INTERVAL`, and `DEFAULT_MAX_NAME_ATTEMPTS`. Open-registry
  helpers `BUILTIN_CATALOG_TIERS`, `DEFAULT_CATALOG_TIER_REGISTRY`,
  `DEFAULT_EVENT_TYPE_REGISTRY`, `DEFAULT_METHOD_REGISTRY`, and
  `DEFAULT_ENV_STRIP_PREFIXES` are exported as well.
- Recipes default to platform `DEFAULT_RECIPE_TIMEOUTS` (re-exported as
  `RECIPE_DEFAULT_TIMEOUTS`) and accept `deadlineAt`/`timeoutMs` plus a deterministic
  `now` clock.

### Embedded in-process service

```ts
import {
  createCoordService,
  ensureCoordinatorParticipant,
} from '@dirijen/coordination';

const coord = createCoordService({
  path: ':memory:', // or coordDbPath(stateDir) -> <stateDir>/dirijen.db
  // dirijen,       // optional @dirijen/runtime Dirijen instance for live sessions
  // stateDir,      // enables user-tier agent-catalog.json and DIRIJEN_STATE_DIR (canonical platform env key)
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

### Loopback MCP bridge (session-scoped tools)

`startMcpBridge({ service, pluginDispatch? })` (re-exported from `@dirijen/coordination`) binds `127.0.0.1:0` with per-session bearer tokens and routes `GET /health`, `POST /v1/agent` (coordination broker dispatch under the session actor lease), `POST /v1/skills` (live static/dynamic skill rendering over `@dirijen/runtime`), and `POST /v1/plugin` (optional host plugin `agent:tools` dispatch). Tokens are held in memory only, compared in constant time, revoked on session teardown/shutdown, and never exposed in sanitized session status. `createSessionSurface({ bridge, stateDir, service?, recallOnly? })` emits the memory-only `dirijen` MCP spec (capability-gated by `adapter.capabilities.mcp`) and the runtime skill-preload surface; recall-only hosts omit bridge URL/token env.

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
- **Single source of truth for DB-backed state:** Runs, participants, messages, journal events, leases, workspace records, the `db` catalog tier, and blackboard state live in `coord_*` tables inside `<stateDir>/dirijen.db` via `@dirijen/platform`'s shared `openStateDatabase` bootstrap (`SqlDriver` port, WAL/foreign-key/busy-timeout pragmas, `0600` best-effort permissions, checkpointed close). The canonical table/index specs in `src/store/schema-plan.ts` generate both the base DDL and additive migrations, so fresh and upgraded databases stay identical; row decoders live in `src/store/rows.ts` (corrupt `coord_state` JSON raises typed `CoordError`) and shared slug/cost-tier/enum/caps validators live in `src/validation/index.ts`. File-backed artifacts sit outside SQLite by design: the `user` catalog tier is `<stateDir>/agent-catalog.json`, the `workspace` tier is `<cwd>/.ansambel/agent-catalog.json`, broker discovery files are `<stateDir>/coord-host.json` / `coord.token` / `coord.sock`, and worktrees/staging live under `<repoRoot>/.ansambel/`.
- **Least privilege by construction:** Non-coordinator callers only see attenuated scopes and caps, cannot downgrade trusted catalog cost tiers, and receive sanitized child environments with `DIRIJEN_WEB_*` stripped.
- **Ports over concretions:** Recipes import only `RecipePorts` — no direct store, SQL, or socket access. Host extensions plug in via `CoordHooksPort`.
- **Open registries:** `EventTypeRegistry`, `MethodRegistry`, and `CatalogTierRegistry` are injectable through `createCoordService` (or reachable on the service instance) so plugins can add journal namespaces, broker methods, and catalog tiers without editing core lists; defaults remain seeded for backward compatibility.

## Verification

Run from this package directory (`packages/coordination`):

```bash
bun run typecheck   # strict TypeScript check (tsconfig.base.json)
bun run test        # unit & fast-check property tests
```

Or from the workspace root:

```bash
bun run check       # repo-wide biome/UI lint and static guards (no typecheck)
bun run typecheck   # every package's tsc
bun run test        # each workspace's test script
bun run verify      # check + typecheck + all workspace tests
```

The `fast-check` property suites under [`test/`](./test) assert invariants for
monotonic authority attenuation, catalog cost/capability selection, journal
cursor/barrier replay & abort safety, and mailbox CAS first-answer-wins behavior.
`fast-check` is a **dev** dependency only.

## Documentation

| Doc | What is in it |
|---|---|
| [00 — Index](./docs/00-index.md) | Documentation map and `src/` module inventory. |
| [01 — Architecture & primitives](./docs/01-architecture-and-primitives.md) | `CoordService` wiring, `P1`–`P10` contracts, `participant/fsm.ts` state diagram, `runs.ts`, `events.ts`, `parent-wake.ts`, and `CoordHooksPort`. |
| [02 — Broker & security](./docs/02-broker-and-security.md) | P4 NDJSON wire protocol, host discovery files, 32 built-in `MethodRegistry` methods and scopes, P5 bearer leases, attenuation, `sanitizeChildEnv`, caps/ceilings, and `CoordErrorCode` mapping. |
| [03 — Storage, catalog & workspaces](./docs/03-storage-and-catalog.md) | SQLite `coord_*` schema (11 tables), `CoordStore` port, P9 catalog tier registry & live enrichment, and P6 git worktree lifecycle and integration strategies. |
| [05 — Coordinator, delivery & port](./docs/05-coordinator-and-delivery.md) | The coordinator seat (detach/adopt), persisted delivery with retry and boot replay, outcome policy, rewrite hooks, and the typed `CoordinationPort` for custom orchestrators. |
| [06 — Spend budgets](./docs/06-spend-budgets.md) | Token and cost limits per run root: who can set them, what counts, behaviour at the limit, partial reporting and restarts. |
| [07 — Delegation](./docs/07-delegation.md) | Handing a task to an existing chat: lifecycle, queueing, results, restarts and limits. |
| [04 — Recipes & testing](./docs/04-recipes-and-testing.md) | `RecipePorts` boundary, 4 built-in recipes, tier-aware custom recipe registry & guardrails, test suite & `fast-check` invariants, and honest limitations. |

## Related packages

- [`@dirijen/protocol`](../protocol/README.md) — shared harness-agnostic contract (`Dirijen`, `AttentionRequest`, `AttentionOutcome`, `StreamItem`).
- [`@dirijen/platform`](../platform/README.md) — `SqlDriver` and OS bindings used by `openCoordStore`.
- [`@dirijen/runtime`](../runtime/README.md) — live `Dirijen` sessions and adapter/model lists used for catalog enrichment and spawned participants.
- [`@dirijen/cli`](../cli/README.md) — exposes `dirijen agent` commands talking to the P4 broker.
- [`@dirijen/web`](../web/README.md) — mounts `/api/coordination/*` HTTP/SSE routes and hosts the coordination UI.
