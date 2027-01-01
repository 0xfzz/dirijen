# `@dirijen/coordination` — documentation

Reference manual for the multi-agent coordination primitives (`P1`–`P10`),
single-writer RPC broker, security model, SQLite persistence, agent catalog,
git worktree leases, and composable recipes in `@dirijen/coordination`. For a
package overview and quick start, see [README.md](../README.md).

| Doc | What is in it |
|---|---|
| [01 — Architecture & primitives](./01-architecture-and-primitives.md) | `CoordService` composition, `P1`–`P10` contracts, `participant-fsm.ts` state machine, `runs.ts`, canonical journal events, `parent-wake.ts`, and `CoordHooksPort`. |
| [02 — Broker & security](./02-broker-and-security.md) | P4 NDJSON wire framing, host discovery (`coord-host.json`, `coord.token`, `coord.sock`), 32 built-in `MethodRegistry` methods and scopes, P5 bearer leases, monotonic attenuation, `sanitizeChildEnv`, caps/ceilings, and `CoordErrorCode` mapping. |
| [03 — Storage, catalog & workspaces](./03-storage-and-catalog.md) | SQLite `coord_*` schema (11 tables), `CoordStore` port, WAL/migrations/pruning, P9 catalog tier registry & live enrichment, and P6 git worktree leases, the repository lock, environment provisioning and integration strategies. |
| [05 — Coordinator, delivery & port](./05-coordinator-and-delivery.md) | The coordinator seat (detach/adopt), persisted message delivery with retry and boot replay, outcome policy, rewrite hooks, and the typed `CoordinationPort` for custom orchestrators. |
| [06 — Spend budgets](./06-spend-budgets.md) | Token and cost limits per run root: who can set them, what counts, behaviour at the limit, partial reporting and restarts. |
| [07 — Delegation](./07-delegation.md) | Handing a task to an existing chat: lifecycle, queueing, results, restarts and limits. |
| [04 — Recipes & testing](./04-recipes-and-testing.md) | `RecipePorts` boundary, the 4 built-in recipes (`runCouncil`, `runWorkflow`, `runPairReview`, `runMapReduce`), tier-aware custom recipe registry (`builtin < plugin < user < workspace`), test suite & `fast-check` property invariants, and honest limitations. |

## Source module map

All public symbols are re-exported from [`src/index.ts`](../src/index.ts) (package export `.`); internal helper modules are marked.

| File | Primitive / role | Key exports |
|---|---|---|
| `src/types.ts` | Contracts & constants | Branded IDs, `CoordError`, `COST_TIERS`/`CostTier`, `COORD_SCOPES`/`CoordScope`, `CoordCaps`, `CAP_CEILINGS`, all port interfaces, `CoordHooksPort` |
| `src/validation/index.ts` | Shared validation/normalization | `sanitizeSlug`, `isCostTier`/`parseCostTier`/`assertCostTier`, `minCostTier`/`maxCostTier`, enum/scope/caps parsers |
| `src/config/env-contract.ts` | Child env contract | `AGENT_ENV_KEYS`, `AGENT_ENV_PREFIX`, `WEB_ENV_PREFIX`, `DEFAULT_ENV_STRIP_PREFIXES`, `DANGEROUS_EXTRA_ENV_KEYS`, `buildAgentEnv`, `sanitizeChildEnv` |
| `src/io-ports.ts` | Injectable I/O ports (internal) | `CoordinationFsPort`, `HostProcessPort`, `defaultCoordinationFs`, `defaultHostProcess` |
| `src/ids.ts` | IDs & addresses | `newParticipantId`, `newMessageId`, `newLeaseId`, `newWorkspaceId`, `participantAddress`, `channelAddress`, `isChannelAddress` |
| `src/events.ts` | Event vocabulary & registry | `COORD_CORE_EVENTS`, `COORD_ASK_EVENT_TYPES`, `EventTypeRegistry`, `createEventTypeRegistry`, `DEFAULT_EVENT_TYPE_REGISTRY`, legacy `RECIPE_EVENT_PREFIX`/`isCoreEventType`/`isRecipeEventType`/`assertEventType` |
| `src/participant/fsm.ts` | P1 FSM | `PARTICIPANT_TRANSITIONS`, `canTransitionParticipant`, `assertParticipantTransition`, `isTerminalParticipantState`, `isActiveSlotState`, `isRootCoordinator`, `isActiveWorkerSlot`, `transitionParticipant` |
| `src/participant.ts` | P1 Participant | `createParticipantService`, `ParticipantService`, `ParticipantServiceOptions` |
| `src/mailbox.ts` | P2 Mailbox | `createMailbox`, `MAX_MESSAGE_BYTES`, `MailboxOptions` |
| `src/journal.ts` | P3 Journal & Wait | `createJournal`, `JournalService`, `JournalOptions` |
| `src/broker.ts` | P4 Broker RPC | `COORD_METHODS` (legacy snapshot), `MethodRegistry`, `MAX_FRAME_BYTES`, `dispatchCoordRequest`, `createCoordServer`, `createCoordClient` |
| `src/catalog/tiers.ts` | Catalog tier registry | `CatalogTierRegistry`, `CatalogTierSpec`, `BUILTIN_CATALOG_TIERS`, `DEFAULT_CATALOG_TIER_REGISTRY` |
| `src/host.ts` | P4 Host discovery | `startCoordHost`, `coordHostPaths`, `readCoordHostDescriptor`, `readCoordToken`, `requireCoordToken`, `pingCoordHost`, `isPidAlive` |
| `src/authority.ts` | P5 Authority & Lease | `createAuthority`, `attenuateChildScopes`, `attenuateChildCaps`, `minCostTier`, `isDescendant`, `hashToken` |
| `src/workspace.ts` | P6 Workspace Lease | `createWorkspaceService`, `approveWorktreeConfig`, `GitRunner`, `GitRunResult`, `WorkspaceServiceOptions` |
| `src/workspace/` | Worktree policy | git port, commit identity/signing, hook guard, checkpoint/restore, strategies, snapshot, `provision/` (`.dirijen/worktree.json`) |
| `src/lock/` | Locks | `createRepositoryLock`, `withLockFile`, the stepwise lock protocol, keyed in-process mutex |
| `src/watch.ts` | P7 Watch & Settle | `createWatch`, `WatchService`, `WatchOptions`, `DEFAULT_WATCH_LIMITS`, `resolveWatchLimits`, `DEFAULT_SETTLE_DELAY_MS` |
| `src/watch/contracts.ts` | Watch limits/timers | `WatchLimits`, `WatchService`, `WatchOptions` |
| `src/attention.ts` | P8 Attention Bridge | `createAttentionBridge`, `DEFAULT_ESCALATION_DELEGATION_POLICY`, `composeEscalationBody`, `attentionOutcomeSummary` |
| `src/catalog.ts` | P9 Agent Catalog | `createCatalog`, `CatalogOptions` |
| `src/state-store.ts` | P10 Run Store | `createStateStore`, `MAX_STATE_KEY_LENGTH`, `MAX_STATE_VALUE_BYTES`, `MAX_STATE_ENTRIES_PER_ROOT` |
| `src/runs.ts` | Run envelope | `createRunService`, `RunServiceOptions` |
| `src/parent-wake.ts` | Wakeup digests | `createParentWake`, `buildCoordMessageWakePrompt`, `hasActiveChildren`, `ParentWakeService` |
| `src/store.ts` | SQLite persistence | `openCoordStore`, `CoordStore`, `CoordStoreOptions`, `LeaseRecord`, `leaseClaimsFromRecord`, `parseRecord`, `DEFAULT_COORD_EVENT_RETENTION`, `DEFAULT_EVENT_PRUNE_INTERVAL` |
| `src/store/schema-plan.ts` | Schema & migrations (internal) | `COORD_SCHEMA_TABLES`, `COORD_SCHEMA_SQL`, `COORD_SCHEMA_STEPS` |
| `src/delegation/` | Delegation | `DelegationService`, `DelegationSessionPort`, `isOpenDelegation`, `formatDelegationResults` |
| `src/budget/` | Spend budgets | `UsageProfileRegistry`, `parseBudgetFlags`, `formatBudgetStatus`, `RunBudgets`, `RunBudgetStatus` |
| `src/service.ts` | Composition root | `createCoordService`, `coordDbPath`, `ensureCoordinatorParticipant`, `CoordService`, `CoordServiceOptions` |
| `src/recipes/types.ts` | Recipe boundary | `RecipePorts` |
| `src/recipes/run-context.ts` | Recipe deadlines/clock | `RECIPE_DEFAULT_TIMEOUTS`, `resolveRecipeDeadline`, `RecipeDeadline`, `RecipeDeadlineInput` |
| `src/recipes/index.ts` | Built-in reference recipes | `runCouncil`, `runWorkflow`, `runPairReview`, `runMapReduce` |
| `src/recipes/registry.ts` | Tier-aware custom recipe registry | `createRecipeRegistry`, `RecipeRegistry`, `RecipeProvider`, `CustomRecipeDefinition`, `RecipeUpsertSpec`, `RECIPE_RESERVED_IDS` |

## Dependencies

| Dependency | Kind | Purpose |
|---|---|---|
| `@dirijen/protocol` | runtime | `Dirijen`, `AdapterInfo`, `Model`, `AttentionRequest`, `AttentionOutcome`, `StreamItem`, `createDirijenBlockPrompt` |
| `@dirijen/platform` | runtime | `SqlDriver`, `SqlDatabase`, `openStateDatabase`, `applyStateSchema`, `secureStateDatabasePermissionsSync`, shared state-root/timeout constants |
| `@dirijen/runtime` | runtime | Live `Dirijen` session creation/resume, event subscription, and adapter/model enrichment |
| `effect` | runtime | Structured concurrency, timers, and failure handling |
| `valibot` | runtime | Boundary validation/decoding |
| `fast-check` | dev | Executable property-based invariant tests in `test/*.property.test.ts` |
| `typescript` | dev | Strict typechecking (`tsconfig.base.json`, provided at repo root) |

I/O uses Node/Bun built-ins (`node:crypto`, `node:fs`, `node:net`, `node:child_process`, `node:os`, `node:path`, `node:string_decoder`) alongside the generic `effect`/`valibot` libraries.
