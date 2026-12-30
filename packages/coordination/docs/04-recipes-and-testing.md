# 04 — Recipes & testing

Coordination patterns in [`src/recipes/`](../src/recipes) are thin reference
functions composed **solely** from public primitive ports (`RecipePorts`). They
never touch SQLite, sockets, or internal service fields directly.

## The `RecipePorts` boundary (`src/recipes/types.ts`)

```ts
export interface RecipePorts {
  readonly runs?: RunPort;
  readonly state?: StateStorePort;
  readonly participants: ParticipantPort;
  readonly catalog: CatalogPort;
  readonly mailbox: MailboxPort;
  readonly journal: JournalPort;
  readonly wait: WaitPort;
  readonly workspace?: WorkspacePort;
  readonly attention?: AttentionBridgePort;
  readonly integrateWorkspace?: (
    participantId: ParticipantId,
    opts: {
      readonly strategy: IntegrateStrategy;
      readonly keepConflict?: boolean;
      readonly keepWorktree?: boolean;
      readonly dryRun?: boolean;
    },
  ) => Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
}
```

A `CoordService` returned by `createCoordService()` already satisfies
`RecipePorts` directly.

## Built-in recipes (`src/recipes/`)

The reserved built-in ids are `council`, `workflow`, `pair-review`, and
`map-reduce`; they are read-only and selected by explicit `@recipe:<id>`
composer mentions (or the `+` menu), never by prose regex or a default
delegation recipe.

| Recipe | Primitives composed | Behavior |
|---|---|---|
| `runCouncil` | `runs`, `catalog`, `participants`, `mailbox`, `state`, `journal`, `wait` | Opens a `council` run and unique `channel:council-<id>`, picks distinct profiles via `excludeProfiles`, spawns peers with `autoSettle: 'explicit_only'`, runs `rounds` of parallel prompts waiting for turn completion, optionally records `council:round:<r>` snapshots in P10 Run Store, and cancels peers on exit when `settlePeersOnExit: true`. |
| `runWorkflow` | `runs`, `participants`, `state`, `journal`, `wait` | Executes a DAG of `WorkflowStep`s (`dependsOn`, `stackOnStep`, `onFailure: 'stop' \| 'continue'`, implicit linear order if no step sets `dependsOn`), persists step records in `wf:<workflowId>:step:<stepId>` (or falls back to `recipe.workflow.step.completed` journal events) so re-running resumes completed steps automatically (`resumedSteps`). |
| `runPairReview` | `runs`, `participants`, `workspace`, `integrateWorkspace`, `state`, `journal`, `wait` | Spawns `coder` in an `isolated` worktree and `reviewer` (with a different profile via `excludeProfiles`, `inspectParticipantIds: [coder.id]`, and a `readonly` worktree stacked on `coder`), reads `pair:verdict:round-<n>` from P10 Run Store, sends revision rounds up to `maxRounds`, and integrates on approval or discards otherwise. |
| `runMapReduce` | `runs`, `participants`, `journal`, `wait` | Spawns shard mappers writing to `mr:shard:<id>` in parallel, spawns a `reducer` declaratively with `dependsOn: mapperIds` and `onDepFailure: 'fail'` so P1 queues it automatically until every mapper settles, waits on the reducer, and closes the run. |

### Tier-aware custom recipes (`src/recipes/registry.ts`)

`createRecipeRegistry` loads folder-per-recipe bundles (`SKILL.md` + optional
`recipe.json` sidecar + `references/*.md`) across four tiers with strict
non-shadowing precedence `builtin < plugin < user < workspace`:

| Tier | Location | Notes |
|---|---|---|
| `builtin` | Bundled `skills/dirijen-recipe-*` assets | Reserved ids, read-only (`RECIPE_RESERVED_IDS`). |
| `plugin` | Registered `RecipeProvider` entries | Exposed via `ctx.recipes` on the server plugin context. |
| `user` | `<stateDir>/recipes/<id>/` | Managed by Settings → Recipes or `/api/coordination/recipes?scope=user`. |
| `workspace` | `<cwd>/<STATE_DIR_NAME>/recipes/<id>/` | Isolated per run cwd; excluded from Turn 1 `<dirijen_skills>` index, badged in UI, and untrusted `defaultMaxCostTier` capped below `frontier`. |

At run start, `prepareRecipeRun` pins `recipePhases`, `recipeInitialPhase`,
`recipeVersion`, `skillDigest`, and `viewerKind` into `coord_runs.meta` so
mid-run recipe edits or deletes never break an in-flight run. Custom recipes
never bypass catalog readiness, `maxCostTier`, worktree isolation, or spawn
caps, and symlinks/path traversal and unknown `{{placeholders}}` are rejected.

### Writing a custom recipe

1. Accept `(ports: RecipePorts, input)` — never import `openCoordStore` or broker internals.
2. Create an explicit run envelope (`ports.runs?.create(...)`) so state, events, and participants stay isolated under one `rootId`.
3. Capture `const cursor = await ports.journal.head()` **before** spawning or prompting so fast settlements are never missed.
4. Always pass `interruptTypes: COORD_ASK_EVENT_TYPES` when waiting for workers that may ask questions or escalate attention.
5. Pass `idempotencyKey` on spawns and `recipe.<name>.<event>` on custom journal events.
6. Use `ports.state` for structured intermediate outputs or lock-free CAS claims instead of stuffing large JSON payloads into journal events.

## Testing & verification

Run from `packages/coordination`:

```bash
bun run typecheck   # tsc -p . (extends ../../tsconfig.base.json)
bun run test        # bun test --timeout 30000 test/*.test.ts
```

### Property-based invariants (`fast-check`)

`fast-check` is a **dev** dependency only (`test/setup-fc.ts` configures
shared run parameters). On failure, fast-check prints a shrunk counterexample
and `seed`.

| Suite | Invariant checked |
|---|---|
| `test/authority.property.test.ts` | Monotonic scope, cap, and `costTier` attenuation never escalate beyond parent or `CAP_CEILINGS`; `catalog-write` never leaks; `sanitizeChildEnv` strips `DIRIJEN_WEB_*`, old `DIRIJEN_AGENT_*`, and dangerous loader keys. |
| `test/catalog.property.test.ts` | `recommend` always selects the cheapest ready matching profile with `costTier <= maxCostTier` (or throws `CATALOG_NO_MATCH`). |
| `test/journal-wait.property.test.ts` | Strictly monotonic `seq`, `rootId` isolation, replay cursor completeness, and clean `AbortSignal` release. |
| `test/mailbox.property.test.ts` | Arbitrary `send` / `reply` / `ack` / `expire` sequences preserve CAS first-answer-wins semantics, never double-answer, and enforce `MAX_MESSAGE_BYTES`. |

### Unit & integration suites

| File | Coverage |
|---|---|
| `test/attention-body.test.ts` | `composeEscalationBody` deduplication edge cases |
| `test/attention-bridge.test.ts` | P8 escalation, delegation policy, bidirectional resolution |
| `test/authority.test.ts` | P5 token hashing, expiry, revocation, multi-hop descendant auth |
| `test/broker.test.ts` | P4 NDJSON framing, auth enforcement, RPC dispatch, socket limits |
| `test/catalog.test.ts` | P9 catalog tier merge, trusted anti-downgrade floor, live adapter enrichment |
| `test/config-options.test.ts` | Platform state-root/env/workspace/recipe-timeout defaults, named timeout/cap overrides, and state limits |
| `test/effect-lifecycles.test.ts` | Effect/TestClock resource lifecycles: git timeout/output kill, socket cleanup, timer cancellation, host idle/wait close |
| `test/extensibility-registries.test.ts` | Plugin-registered journal event namespace, broker method dispatch, and data-only catalog tier |
| `test/hardening-and-primitives.test.ts` | P10 CAS state store, `coord_runs` budgets/close, DAG deps, cross-run guards |
| `test/journal-mailbox.test.ts` | P2 mailbox lifecycle, channels, idempotency, P3 barrier waits |
| `test/origin-run.test.ts` | `ensureOriginRun`, idle handle recycling, env overrides |
| `test/parent-wake.test.ts` | Debounced `<coordination_wakeup>` digests, `markObserved` suppression |
| `test/participant-watch.test.ts` | P1 FSM, queue promotion, P7 timeouts, implicit settle, boot reconciliation |
| `test/phase2-helpers.test.ts` | Agent env contract, keyed mutex, coordinator factory, recipe run-context clock/deadlines, injected fs/process/git ports |
| `test/recipe-registry.test.ts` | Tier precedence, reserved ids, symlink/traversal rejection, placeholder/sidecar caps, and `RecipeProvider` contributions |
| `test/recipes.test.ts` | End-to-end tests for all 4 built-in recipes over `RecipePorts` |
| `test/settlement-pipeline.test.ts` | Unified cancel/fail/timeout/report-failure settlement pipeline (asks, events, hooks, cascade, slot release, boot reconciliation) |
| `test/store-hardening.test.ts` | Fresh-vs-migrated schema parity, typed corrupt-state decoding, and shared validation/param parsing |
| `test/workspace.test.ts` | P6 worktree creation, dirty propagation, stacking, readonly, dry-run, merge/patch/cherry-pick/discard |
| `test/integration-identity.test.ts` | Identity, trailer, hooks, signing, refusal without half-applied state |
| `test/provisioning*.test.ts` | Approval gate, config validation, contained copies, ports, setup, `includeDirty` |
| `test/repo-lock*.test.ts` | Lock protocol under random interleavings and crashes, and against real processes |

## Honest limitations

- **In-memory waiter notifications:** `journal.wait` and `journal.subscribe` wake from in-process `append()` calls; the single-writer P4 broker design assumes one process owns writes to a given `dirijen.db`.
- **Event retention window:** `coord_events` prunes old rows past `retainEvents` (default `10_000`) every `1_000` writes. Long-lived durable workflow outputs belong in P10 `coord_state`, not solely in journal history.
- **Lock scope:** Worktree mutations hold `<gitCommonDir>/dirijen.lock` across processes; catalog file locks (`withFileLock`) serialize within one host process.
- **Best-effort OS permissions:** `chmod 0600` / `0700` on SQLite files, discovery files, and unix sockets are best-effort on platforms where POSIX modes are no-ops.
- **Optional git dependency for P6:** Isolated and readonly worktrees require `git` and at least one commit (`HEAD`); non-git directories or empty repos must use `workspaceMode: 'shared'`.
- **Timeout pause granularity:** Turn timeouts pause while blocked on escalated attention requests and resume with remaining time, but are not persisted across host restarts (`reconcileOnBoot` fails orphaned non-root running/blocked workers with `host_restarted`).
- **Prototype status:** APIs may evolve as Dirijen develops.
