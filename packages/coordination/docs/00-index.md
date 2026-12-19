# `@dirijen/coordination` — documentation

Reference manual for the multi-agent coordination primitives (`P1`–`P10`),
single-writer RPC broker, security model, SQLite persistence, agent catalog,
git worktree leases, and composable recipes in `@dirijen/coordination`. For a
package overview and quick start, see [README.md](../README.md).

| Doc | What is in it |
|---|---|
| [01 — Architecture & primitives](./01-architecture-and-primitives.md) | `CoordService` composition, `P1`–`P10` contracts, `participant-fsm.ts` state machine, `runs.ts`, canonical journal events, `parent-wake.ts`, and `CoordHooksPort`. |
| [02 — Broker & security](./02-broker-and-security.md) | P4 NDJSON wire framing, host discovery (`coord-host.json`, `coord.token`, `coord.sock`), all 31 `COORD_METHODS` and scopes, P5 bearer leases, monotonic attenuation, `sanitizeChildEnv`, caps/ceilings, and `CoordErrorCode` mapping. |
| [03 — Storage, catalog & workspaces](./03-storage-and-catalog.md) | SQLite `coord_*` schema (8 tables), `CoordStore` port, WAL/migrations/pruning, P9 3-tier Agent Catalog & live enrichment, and P6 git worktree leases & integration strategies. |
| [04 — Recipes & testing](./04-recipes-and-testing.md) | `RecipePorts` boundary, all 6 reference recipes (`runOrchestrator`, `runCouncil`, `runWorkflow`, `runPairReview`, `runBlackboardSwarm`, `runMapReduce`), test suite & `fast-check` property invariants, and honest limitations. |

## Source module map

All public symbols are re-exported from [`src/index.ts`](../src/index.ts) (package export `.`).

| File | Primitive / role | Key exports |
|---|---|---|
| `src/types.ts` | Contracts & constants | Branded IDs, `CoordError`, `CostTier`, `CoordScope`, `CoordCaps`, `CAP_CEILINGS`, all port interfaces, `CoordHooksPort` |
| `src/ids.ts` | IDs & addresses | `newParticipantId`, `newMessageId`, `newLeaseId`, `newWorkspaceId`, `participantAddress`, `channelAddress`, `isChannelAddress` |
| `src/events.ts` | Event vocabulary | `COORD_CORE_EVENTS`, `COORD_ASK_EVENT_TYPES`, `RECIPE_EVENT_PREFIX`, `isCoreEventType`, `isRecipeEventType`, `assertEventType` |
| `src/participant-fsm.ts` | P1 FSM | `PARTICIPANT_TRANSITIONS`, `canTransitionParticipant`, `assertParticipantTransition`, `isTerminalParticipantState`, `isActiveSlotState`, `isRootCoordinator`, `isActiveWorkerSlot`, `transitionParticipant` |
| `src/participant.ts` | P1 Participant | `createParticipantService`, `ParticipantService`, `ParticipantServiceOptions` |
| `src/mailbox.ts` | P2 Mailbox | `createMailbox`, `MAX_MESSAGE_BYTES`, `MailboxOptions` |
| `src/journal.ts` | P3 Journal & Wait | `createJournal`, `JournalService`, `JournalOptions` |
| `src/broker.ts` | P4 Broker RPC | `COORD_METHODS`, `MAX_FRAME_BYTES`, `dispatchCoordRequest`, `createCoordServer`, `createCoordClient` |
| `src/host.ts` | P4 Host discovery | `startCoordHost`, `coordHostPaths`, `readCoordHostDescriptor`, `readCoordToken`, `requireCoordToken`, `pingCoordHost`, `isPidAlive` |
| `src/authority.ts` | P5 Authority & Lease | `createAuthority`, `attenuateChildScopes`, `attenuateChildCaps`, `minCostTier`, `isDescendant`, `sanitizeChildEnv`, `hashToken` |
| `src/workspace.ts` | P6 Workspace Lease | `createWorkspaceService`, `GitRunner`, `GitRunResult`, `WorkspaceServiceOptions` |
| `src/watch.ts` | P7 Watch & Settle | `createWatch`, `WatchService`, `WatchOptions` |
| `src/attention.ts` | P8 Attention Bridge | `createAttentionBridge`, `DEFAULT_ESCALATION_DELEGATION_POLICY`, `composeEscalationBody`, `attentionOutcomeSummary` |
| `src/catalog.ts` | P9 Agent Catalog | `createCatalog`, `CatalogOptions` |
| `src/state-store.ts` | P10 Run Store | `createStateStore`, `MAX_STATE_KEY_LENGTH`, `MAX_STATE_VALUE_BYTES`, `MAX_STATE_ENTRIES_PER_ROOT` |
| `src/runs.ts` | Run envelope | `createRunService`, `RunServiceOptions` |
| `src/parent-wake.ts` | Wakeup digests | `createParentWake`, `buildCoordMessageWakePrompt`, `hasActiveChildren`, `ParentWakeService` |
| `src/store.ts` | SQLite persistence | `openCoordStore`, `CoordStore`, `CoordStoreOptions`, `LeaseRecord`, `leaseClaimsFromRecord`, `parseRecord` |
| `src/service.ts` | Composition root | `createCoordService`, `coordDbPath`, `ensureCoordinatorParticipant`, `CoordService`, `CoordServiceOptions` |
| `src/recipes/types.ts` | Recipe boundary | `RecipePorts` |
| `src/recipes/*.ts` | Reference recipes | `runOrchestrator`, `runCouncil`, `runWorkflow`, `runPairReview`, `runBlackboardSwarm`, `runMapReduce` |

## Dependencies

| Dependency | Kind | Purpose |
|---|---|---|
| `@dirijen/protocol` | runtime | `Dirijen`, `AdapterInfo`, `Model`, `AttentionRequest`, `AttentionOutcome`, `StreamItem`, `createDirijenBlockPrompt` |
| `@dirijen/platform` | runtime | `SqlDriver`, `SqlDatabase`, `createDefaultSqlDriver`, `openSqlDatabase` |
| `fast-check` | dev | Executable property-based invariant tests in `test/*.property.test.ts` |
| `typescript` | dev | Strict typechecking (`tsconfig.strictest.json`) |

No external runtime npm dependencies are used; I/O uses Node/Bun built-ins (`node:crypto`, `node:fs`, `node:net`, `node:child_process`, `node:os`, `node:path`, `node:string_decoder`).
