# 03 — Storage, catalog & workspaces

This guide covers SQLite persistence (`src/store.ts`), **P9 Agent Catalog**
(`src/catalog.ts`), and **P6 Workspace Lease** (`src/workspace.ts`).

## SQLite store (`src/store.ts`)

`openCoordStore(opts)` persists all coordination state in `coord_*` tables
inside `<stateDir>/dirijen.db` (shared alongside `core_*` tables owned by
`@dirijen/runtime`). It accesses SQLite strictly through `@dirijen/platform`'s
`SqlDriver` / `SqlDatabase` port.

### Connection & durability settings

- **Mode:** `PRAGMA journal_mode = WAL;` and `PRAGMA busy_timeout = 5000;` (skipped when `readonly: true`; tolerated if driver ignores them).
- **Permissions:** Best-effort `chmod 0600` on the database file and `-wal` / `-shm` sidecars when `openCoordStore` owns a file path.
- **Transactions:** `transaction(fn)` uses `BEGIN IMMEDIATE` at depth 0 and `SAVEPOINT coord_sp_<n>` for nested transactions.
- **Event retention:** `retainEvents` defaults to `10_000` (`MAX_COORD_EVENTS`), pruned every `1_000` writes (`EVENT_PRUNE_INTERVAL`).
- **Additive migrations:** `runMigrations(db)` creates tables idempotently and adds missing columns/unique indexes on existing databases.

### Schema (`coord_*` — 8 tables)

| Table | Primary key | Purpose & notable indexes |
|---|---|---|
| `coord_runs` | `id` | Run envelopes (`origin_session_id`, `cwd`, `kind`, `title`, `state`, `meta_json`, `deadline_at`). Indexed on `(cwd, created_at DESC)`. |
| `coord_participants` | `id` | Participants (`address` UNIQUE, `root_id`, `parent_id`, `session_id`, `role`, `name`, `profile_id`, `adapter_id`, `model`, `cost_tier`, `cwd`, `depth`, `state`, `data_json`, `queued_brief_json`, `idempotency_key`). Unique partial indexes on `(root_id, name)`, `(session_id)`, and `(root_id, idempotency_key)`. |
| `coord_messages` | `seq` (autoincrement) | Mailbox messages (`id` UNIQUE, `root_id`, `from_address`, `to_address`, `thread_id`, `reply_to_id`, `kind`, `status`, `body`, `options_json`, `answer`, `meta_json`, `idempotency_key`). Unique partial index on `(root_id, idempotency_key)`; indexed on `(to_address, status, seq)`, `(thread_id, seq)`, `(root_id, seq)`. |
| `coord_events` | `seq` (autoincrement) | Append-only journal (`type`, `root_id`, `subject_id`, `data_json`, `ts`). Indexed on `(type, seq)`, `(subject_id, seq)`, `(root_id, seq)`. |
| `coord_leases` | `id` | Bearer token leases (`subject_id`, `kind`, `root_id`, `parent_id`, `depth`, `token_sha256` UNIQUE, `scopes_json`, `caps_json`, `issued_at`, `expires_at`, `revoked_at`). Indexed on `subject_id`. |
| `coord_workspaces` | `id` | Git worktree leases (`participant_id`, `root_cwd`, `worktree_path`, `branch`, `base_commit`, `seeded_skill_path`, `created_at`, `integrated_at`). Indexed on `participant_id`. |
| `coord_catalog` | `id` | DB-tier agent catalog entries (`title`, `adapter_id`, `model`, `cost_tier`, `capabilities_json`, `good_for`, `avoid_for`, `effort`, `permission_mode`, `priority`, `enabled`, `updated_at`). Indexed on `(enabled, cost_tier, priority DESC)` and `(adapter_id, model)`. |
| `coord_state` | `(root_id, key)` | P10 Run Store blackboard (`value_json`, `version`, `updated_by`, `updated_at`). Indexed on `(root_id, updated_at DESC)`. |

## P9 — Agent Catalog (`src/catalog.ts`)

The Agent Catalog maps human/coordinator intent (`profileId` or required
`capabilities`) to explicit `(adapterId, model, costTier)` targets. No vendor
harness names or model identifiers are hardcoded in `@dirijen/coordination`.

### Three-tier precedence

Profiles are merged in order **`db` < `user` < `workspace`** (later tiers
override matching `id`s):

| Tier | Location | Writable via |
|---|---|---|
| `db` | `coord_catalog` table in `dirijen.db` | `catalog.upsert(entry, { scope: 'db' })` |
| `user` | `<stateDir>/agent-catalog.json` | `catalog.upsert(entry, { scope: 'user' })` |
| `workspace` | `<cwd>/.dirijen/agent-catalog.json` | `catalog.upsert(entry, { scope: 'workspace', cwd })` |

File writes are serialized per path (`withFileLock`) and written atomically via
temp file + `renameSync`.

### Security guardrails on workspace overrides

- **Cost-tier anti-downgrade floor:** A `workspace` entry targeting the same `(adapterId, model)` as any `db` or `user` entry cannot lower `costTier` below the lowest trusted tier for that target.
- **Permission-mode suppression:** For non-coordinator callers, `permissionMode` from `workspace`-tier entries is ignored during `resolveSpawnTarget`.

### Cost tiers & ranking

```ts
COST_TIER_RANK = {
  free: 0,
  economy: 1,
  standard: 2,
  frontier: 3,
}
```

`recommend(match, { cwd? })` filters to `ready === true`, excludes
`excludeProfiles`, requires `costTier <= maxCostTier` (default `'standard'`),
optionally constrains `adapterId`, requires **all** normalized lowercase
`capabilities`, and sorts by:

1. `preferredCostTier` match first (if provided)
2. Lowest `COST_TIER_RANK`
3. Highest `priority`
4. Lexicographic `id`

### Live adapter/model enrichment

When a `Dirijen` runtime instance is provided, `enrichEntry` checks
`dirijen.adapters.list()` and (when `adapter.models.listable`) caches
`dirijen.adapters.models(adapter.id)`:

| Field | Possible values |
|---|---|
| `adapterInstalled` | `probe?.installed ?? true` |
| `adapterAuthenticated` | `false` if uninstalled or `probe.auth.state === 'unauthenticated'` |
| `modelStatus` | `'fixed'` (non-selectable adapter), `'verified'` (found in live model list, includes `contextWindow`), `'missing'` (empty on selectable adapter or absent from list), `'unverified'` (no runtime, non-listable, or list call threw) |
| `ready` | `enabled && adapterInstalled && adapterAuthenticated && modelStatus !== 'missing'` |

### Target resolution (`resolveSpawnTarget`)

1. If `profileId` is given: loads enriched profile, verifies `ready`, checks `costTier <= min(requestedMaxCost, lease.caps.maxCostTier)`.
2. Else if `match` is given: runs `recommend(...)` clamped to effective `maxCostTier`.
3. Else requires explicit `adapterId` and (for selectable adapters) explicit `model` — **blind adapter spawns without a model throw `MODEL_REQUIRED`**.
4. Checks whether `(adapterId, model)` matches a trusted (`db`/`user`) enabled catalog entry; if so, enforces its `costTier` and inherits its `profileId`, `effort`, and `permissionMode`.
5. Otherwise requires `lease.caps.allowUncatalogedModels === true` (throws `MODEL_NOT_CATALOGED` if false) and treats the uncataloged target as **`'frontier'`** so accidental uncataloged spawns cannot bypass budget caps.

`discoverAdapterModels()` returns registered adapters, readiness, and models
cross-referenced with `catalogProfileIds`.

## P6 — Workspace Lease (`src/workspace.ts`)

Gives spawned participants optional isolated or readonly git worktrees behind
the `WorkspacePort` and injectable `GitRunner` (30s timeout, 16 MiB output cap
per git command).

### Layout & containment

- Isolated worktrees: `<repoRoot>/.dirijen/worktrees/<rootSlug>/<slug>` on branch `dirijen/coord/<rootSlug>/<slug>`.
- Readonly inspection worktrees: `<repoRoot>/.dirijen/worktrees/<rootSlug>/<slug>` detached at `baseCommit` (branch label `dirijen/readonly/<sha12>`).
- Collision handling appends `-2`, `-3`, … up to 999.
- Path containment (`ensureInside`) rejects any slug escaping `.dirijen/worktrees/<rootSlug>`.
- Automatically appends `.dirijen/` to `<gitCommonDir>/info/exclude`.
- All create/integrate/discard operations serialize per resolved `rootCwd` via `withRootLock`.

### Creation options

- `baseRef` — base commit/ref to branch from (defaults to `HEAD`).
- `fromParticipantId` — stacks on another participant's worktree branch (automatically snapshots dirty tracked/untracked changes on the source worktree first).
- `includeDirty` — applies `git diff --binary HEAD` from `rootCwd` into the new isolated worktree (ignored for `readonly`).
- `readonly` — creates a detached inspection worktree that cannot be integrated (`INVALID_STATE`).
- **Seeded skill:** For non-readonly worktrees, if `<repoRoot>/.agents/skills/dirijen-agent/SKILL.md` exists and is absent in the worktree, it is copied into the worktree and recorded in `seededSkillPath` so `diff` and auto-snapshot commits exclude it.

### Diffing & integration strategies

`diff(lease, { stat? })` compares `lease.baseCommit` against the live worktree
(returning `{ stat, patch, untracked }` excluding `.dirijen/` and
`seededSkillPath`).

`integrate(lease, { strategy, keepConflict?, keepWorktree?, dryRun? })`:

| Strategy | Behavior |
|---|---|
| `merge` | `git merge --no-verify --no-ff <branch>` (aborts on conflict unless `keepConflict: true`) |
| `cherry-pick` | Replays `baseCommit..branch` commits in chronological order (aborts on conflict unless `keepConflict: true`) |
| `patch` | Generates `git diff --binary baseCommit..branch`, runs `--check`, then applies with `--3way --binary` |
| `discard` | Removes worktree and deletes non-readonly branch without touching `rootCwd` |

Additional guarantees:

- **Auto-snapshot:** Before non-discard integration (or stacking), dirty tracked and untracked files (excluding `seededSkillPath`) are committed with `--no-verify` and synthetic coordinator identity (`Dirijen Coordinator <coord@example.com>`).
- **Mid-operation guard:** Fails fast with `WORKTREE_CONFLICT` if `MERGE_HEAD`, `REBASE_HEAD`, or `CHERRY_PICK_HEAD` exists in `rootCwd`.
- **Dry-run staging (`dryRun: true`):** Creates a detached staging worktree under `.dirijen/staging/<participant>-<rand>`, runs the strategy there with `keepConflict: false`, and always removes the staging worktree afterwards.
- **Cleanup:** On clean non-dry-run integration (unless `keepWorktree: true`), removes the worktree, runs `git worktree prune`, and deletes the `dirijen/coord/...` branch.
