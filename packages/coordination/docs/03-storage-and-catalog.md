# 03 — Storage, catalog & workspaces

This guide covers SQLite persistence (`src/store.ts`), **P9 Agent Catalog**
(`src/catalog.ts`), and **P6 Workspace Lease** (`src/workspace.ts`).

## SQLite store (`src/store.ts`)

`openCoordStore(opts)` persists DB-backed coordination state (runs, participants,
messages, journal events, leases, workspace records, `db` catalog entries, and
blackboard state) in `coord_*` tables inside `<stateDir>/dirijen.db` (shared
alongside `core_*` tables owned by `@dirijen/runtime`). It accesses SQLite strictly
through `@dirijen/platform`'s `SqlDriver` / `SqlDatabase` port.

File-backed artifacts remain outside SQLite: the built-in `user` catalog tier is
`<stateDir>/agent-catalog.json` (`<home>/.dirijen/agent-catalog.json` by default),
the `workspace` tier is `<cwd>/.ansambel/agent-catalog.json`, host discovery writes
`<stateDir>/coord-host.json`, `<stateDir>/coord.token`, and the broker socket, and
worktree/staging directories live under `<repoRoot>/.ansambel/` (`WORKSPACE_DIR_NAME`).

### Connection & durability settings

`openCoordStore(opts)` delegates to `@dirijen/platform`'s shared `openStateDatabase` helper, the same bootstrap runtime and web hosts use in central wiring:

- **Mode:** Shared defaults (`PRAGMA journal_mode = WAL;`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`, `temp_store = MEMORY`, 64 MiB journal/mmap caps) are skipped when `readonly: true`; pragma errors are tolerated for custom drivers (`lenientPragmas: true`).
- **Permissions:** Best-effort `chmod 0600` on the owned database file and `-wal` / `-shm` sidecars (initial open + one-shot sidecar hardening when they appear), through the platform FS binding.
- **Close:** Best-effort `PRAGMA wal_checkpoint(TRUNCATE)`, closes only owned databases, then re-applies permissions; idempotent.
- **Transactions:** `transaction(fn)` uses `BEGIN IMMEDIATE` at depth 0 and `SAVEPOINT coord_sp_<n>` for nested transactions.
- **Event retention:** `retainEvents` defaults to `10_000` (`DEFAULT_COORD_EVENT_RETENTION`), pruned every `1_000` writes (`DEFAULT_EVENT_PRUNE_INTERVAL`).
- **Single-source schema/migrations:** `schema-plan.ts` defines canonical table/column/index specs with migration-only columns flagged; it generates both `COORD_SCHEMA_SQL` and `COORD_SCHEMA_STEPS` (`runMigrations(db)` delegates to platform `applyStateSchema`). Fresh and legacy-migrated schemas are covered by a parity test.
- **Row decoding:** `store/rows.ts` holds the single schema-backed decoder layer; corrupt persisted `coord_state.value_json` raises typed `CoordError('INVALID_STATE')`.

### Schema (`coord_*` — 11 tables)

| Table | Primary key | Purpose & notable indexes |
|---|---|---|
| `coord_runs` | `id` | Run envelopes (`origin_session_id`, `creator_session_id`, `cwd`, `kind`, `title`, `state`, `meta_json`, `deadline_at`). `creator_session_id` is the chat whose agent opened the run; the server sets it. Indexed on `(cwd, created_at DESC)`. |
| `coord_participants` | `id` | Participants (`address` UNIQUE, `root_id`, `parent_id`, `session_id`, `role`, `name`, `profile_id`, `adapter_id`, `model`, `cost_tier`, `cwd`, `depth`, `state`, `data_json`, `queued_brief_json`, `idempotency_key`). Unique partial indexes on `(root_id, name)`, `(session_id)`, and `(root_id, idempotency_key)`. |
| `coord_messages` | `seq` (autoincrement) | Mailbox messages (`id` UNIQUE, `root_id`, `from_address`, `to_address`, `thread_id`, `reply_to_id`, `kind`, `status`, `body`, `options_json`, `answer`, `meta_json`, `idempotency_key`). Unique partial index on `(root_id, idempotency_key)`; indexed on `(to_address, status, seq)`, `(thread_id, seq)`, `(root_id, seq)`. |
| `coord_events` | `seq` (autoincrement) | Append-only journal (`type`, `root_id`, `subject_id`, `data_json`, `ts`). Indexed on `(type, seq)`, `(subject_id, seq)`, `(root_id, seq)`. |
| `coord_leases` | `id` | Bearer token leases (`subject_id`, `kind`, `root_id`, `parent_id`, `depth`, `token_sha256` UNIQUE, `scopes_json`, `caps_json`, `issued_at`, `expires_at`, `revoked_at`). Indexed on `subject_id`. |
| `coord_workspaces` | `id` | Git worktree leases (`participant_id`, `root_cwd`, `worktree_path`, `branch`, `base_commit`, `seeded_skill_path`, `port`, `provisioned_json`, `created_at`, `integrated_at`). Indexed on `participant_id`. |
| `coord_catalog` | `id` | DB-tier agent catalog entries (`title`, `adapter_id`, `model`, `cost_tier`, `capabilities_json`, `good_for`, `avoid_for`, `effort`, `permission_mode`, `priority`, `enabled`, `updated_at`). Indexed on `(enabled, cost_tier, priority DESC)` and `(adapter_id, model)`. |
| `coord_state` | `(root_id, key)` | P10 Run Store blackboard (`value_json`, `version`, `updated_by`, `updated_at`). Indexed on `(root_id, updated_at DESC)`. |
| `coord_budgets` | `root_id` | [Spend budget](./06-spend-budgets.md) settings and totals per root, plus the host default, as JSON (`data_json`). |
| `coord_usage_cursors` | `session_id` | Last counted usage event per session (`data_json`), so replays add nothing. |
| `coord_delegations` | `id` | Tasks one chat delegated to another: both session ids, brief, lifecycle state, delegated turn, result and when the source used it. See [delegation](./07-delegation.md). |

## P9 — Agent Catalog (`src/catalog.ts`)

The Agent Catalog maps human/coordinator intent (`profileId` or required
`capabilities`) to explicit `(adapterId, model, costTier)` targets. No vendor
harness names or model identifiers are hardcoded in `@dirijen/coordination`.

### Catalog tier registry

Profiles are merged in ascending `precedence` order from a declarative
`CatalogTierRegistry`; higher-precedence tiers override matching `id`s. The
default registry is seeded with the historical **`db` < `user` < `workspace`**
tiers:

| Tier | Precedence | Trusted | Location | Writable via |
|---|---|---|---|---|
| `db` | 0 | Yes | `coord_catalog` table in `dirijen.db` | `catalog.upsert(entry, { scope: 'db' })` |
| `user` | 1 | Yes | `<stateDir>/agent-catalog.json` | `catalog.upsert(entry, { scope: 'user' })` |
| `workspace` | 2 | No | `<cwd>/.ansambel/agent-catalog.json` (`WORKSPACE_DIR_NAME`) | `catalog.upsert(entry, { scope: 'workspace', cwd })` |

Plugins/extensions can add a tier as data only via `CatalogTierRegistry`
(`createCoordService({ catalogTiers })`, `service.catalogTiers.register(spec)`,
or `service.catalog.tiers`) without touching `catalog.ts` branches:

```ts
service.catalogTiers.register({
  id: 'team',
  precedence: 3,
  trusted: false,
  storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
});
```

File tier specs carry `storage: { kind: 'file', root: 'stateDir' | 'cwd', segments }`;
`storage: { kind: 'database' }` is limited to the built-in DB tier. Unknown or
duplicate tier ids are rejected with `INVALID_STATE`.

File writes are serialized per path (`withFileLock`) and written atomically via
temp file + `renameSync`.

### Security guardrails on untrusted overrides

- **Cost-tier anti-downgrade floor:** An untrusted tier (`trusted: false`, like built-in `workspace`) targeting the same `(adapterId, model)` as any trusted tier cannot lower `costTier` below the lowest trusted tier for that target.
- **Permission-mode suppression:** For non-coordinator callers, `permissionMode` from untrusted-tier entries is ignored during `resolveSpawnTarget`.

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

0. **Agent coordinator leases** (no `catalog-write` scope) are catalog consumers only: `match`, explicit `adapterId`/`model`, and uncataloged spawns are rejected with `UNAUTHORISED` / `MODEL_REQUIRED`, and `nextStep` instructs the person to fill the agent catalog and mention `@spawn:<profileId>`. Only an explicit, human-configured `profileId` may spawn; `catalog.recommend` and `catalog.discover` are likewise blocked over the broker for these leases.
1. If `profileId` is given: loads enriched profile, verifies `ready`, checks `costTier <= min(requestedMaxCost, lease.caps.maxCostTier)`.
2. Else if `match` is given: runs `recommend(...)` clamped to effective `maxCostTier`.
3. Else requires explicit `adapterId` and (for selectable adapters) explicit `model` — **blind adapter spawns without a model throw `MODEL_REQUIRED`**.
4. Checks whether `(adapterId, model)` matches a trusted-tier enabled catalog entry; if so, enforces its `costTier` and inherits its `profileId`, `effort`, and `permissionMode`.
5. Otherwise requires `lease.caps.allowUncatalogedModels === true` (throws `MODEL_NOT_CATALOGED` if false) and treats the uncataloged target as **`'frontier'`** so accidental uncataloged spawns cannot bypass budget caps.

`discoverAdapterModels()` returns registered adapters, readiness, and models
cross-referenced with `catalogProfileIds`.

## P6 — Workspace Lease (`src/workspace.ts`, `src/workspace/`)

Gives spawned participants optional isolated or readonly git worktrees behind
the `WorkspacePort` and injectable `GitRunner` (30s timeout, 16 MiB output cap
per git command; commits and setup commands have 10 min deadlines).

### Layout, containment and locking

- Defaults are `.ansambel/worktrees/<rootSlug>/<slug>` and branch `dirijen/coord/<rootSlug>/<slug>` (`WORKSPACE_DIR_NAME`, `COORD_BRANCH_PREFIX`); `workspaceConfig` overrides metadata dir/subdirs, branch prefixes, seeded skill, git identity, `integrationHooks`, timeouts/output caps, and slug attempts.
- Readonly inspection worktrees are detached at `baseCommit` (branch label `dirijen/readonly/<sha12>`).
- Collision handling appends `-2`, `-3`, … up to 999.
- Path containment (`ensureInside`) rejects any slug escaping `.ansambel/worktrees/<rootSlug>`.
- Automatically appends `.ansambel/` to `<gitCommonDir>/info/exclude`.
- Create, integrate and discard hold the **repository lock** `<gitCommonDir>/dirijen.lock`, so hosts sharing a repository (web, `agent daemon`, the web panel's own worktree actions) do not interleave. The owner is recorded by pid and process start id; a dead owner is taken over, a live one is waited for (10 min, 15 s from the web panel) and never stolen from. A half-written lock file is never taken over; the error names the file to delete. See `src/lock/lock-protocol.ts`.

### Creation options

- `baseRef` — base commit/ref to branch from (defaults to `HEAD`).
- `fromParticipantId` — stacks on another participant's worktree branch (first snapshots dirty work on the source worktree).
- `includeDirty` — applies `git diff --binary HEAD` from `rootCwd` and copies its untracked, non-ignored files (ignored for `readonly`). A copied file stays out of commits while unchanged; if the participant edits it, integration conflicts with the original still in your checkout.
- `readonly` — creates a detached inspection worktree that cannot be integrated (`INVALID_STATE`) and is not provisioned.
- **Seeded skill:** Disabled by default (`DEFAULT_SEEDED_SKILL_REL = null`); skills are injected on demand by the session skill preload pipeline. An explicit `seededSkillRel` override copies that file and records `seededSkillPath`, which `diff` and snapshot commits exclude.

### Environment provisioning (`.dirijen/worktree.json`)

```json
{
  "setup": ["bun install --frozen-lockfile"],
  "copy": [".env*", "**/.env.local"],
  "port": { "base": 3000, "step": 10 }
}
```

| Key | Meaning |
|---|---|
| `setup` | A command or list of up to 16, run with `/bin/sh -c` in the new worktree, in order. Any failure removes the worktree. Environment is the host's without `DIRIJEN_WEB_*`/`DIRIJEN_AGENT_*`, plus `PORT`. |
| `copy` | Git glob pathspecs for untracked files (ignored ones included) copied from the main checkout. Never committed by snapshots. |
| `port` | Each live lease gets the lowest free `base + n * step` (n ≥ 1) as `PORT`, in setup commands and its sessions. `step` defaults to 10. Ports are not probed, and hosts with different state dirs do not see each other's. |

The file is untrusted input:

- It is read from the **main checkout**, never from a participant's worktree.
- **Nothing in it applies until a person approves those bytes.** Start the host from that repository with `--trust-local-code` (web server or `agent daemon`); the approval is a content hash in `~/.dirijen/code-trust.json`. Unapproved or changed config fails the spawn with `UNAUTHORISED`; unknown keys or malformed input fail it with `INVALID_STATE`.
- Copies reject absolute paths, `..`, `.git`, and links that leave either tree; refused files are listed in the `workspace.created` event.
- Setup is skipped (`setup: "skipped_unreviewed_content"` in that event) when the worktree holds commits the main checkout does not have, such as a stacked participant's.

Approval covers the file, not what its commands read: `setup` still executes scripts and package hooks from the worktree. Allowlisted files that git does not ignore can still be committed by the participant itself.

### Diffing and integration strategies

`diff(lease, { stat? })` compares `lease.baseCommit` against the live worktree
(returning `{ stat, patch, untracked }`, without host-provided files).

`integrate(lease, { strategy, keepConflict?, keepWorktree?, dryRun? })`:

| Strategy | Behavior |
|---|---|
| `merge` | `git merge --no-ff --no-commit`, then `git commit` (aborts on conflict unless `keepConflict: true`) |
| `cherry-pick` | Replays `baseCommit..branch` one `git commit` at a time, keeping authorship (undone as a whole on conflict unless `keepConflict: true`, which leaves git's sequencer ready for `cherry-pick --continue`) |
| `patch` | Generates `git diff --binary baseCommit..branch`, runs `--check`, then applies with `--3way --binary`; you commit it |
| `discard` | Removes worktree and deletes non-readonly branch without touching `rootCwd` |

Commits use the identity, `commit.gpgSign` and hooks of the repository, plus a
`Co-Authored-By: <participant> <participantId@dirijen.invalid>` trailer.

- **All or nothing:** when a hook, signature or missing identity stops a commit, the root checkout is restored and `COMMIT_REJECTED` is thrown (`CommitRejectedError.reason`: `identity_missing`, `signing_failed`, `hook_failed`, `hooks_modified`, `commit_failed`, `rollback_failed`). Files a hook created or edited outside the integrated paths are left alone. `post-commit` hooks of cherry-picks that were later undone have already run.
- **Local work is not overwritten:** staged changes, or local edits to a file the integration touches, return a `conflict` without changing anything.
- **Hooks that the change rewrites are not run:** a change under the hooks directory (`core.hooksPath`), or to `.husky/`, `lefthook*` or `.pre-commit-config*` while hooks are installed, is refused (`hooks_modified`). Use `patch` and review it.
- **Hooks still execute participant code:** a `pre-commit` that runs tests, linters or package scripts runs the merged files. To integrate without hooks, start the host with `--skip-integration-hooks`; neither the repository nor the environment can set it.
- **Other git commands run without hooks** (worktree add, snapshot, ref updates), so checking a participant's branch out does not execute its tracked hooks.
- **Commit messages:** a merge is titled `Merge branch '<branch>'`; the snapshot commit is `chore: snapshot <participantId>`. A `commit-msg` hook that rejects the latter (or a participant's own subjects) stops a `cherry-pick`.
- **Git versions:** `cherry-pick` needs git 2.32+ (`commit --trailer`); running a `pre-merge-commit` hook needs 2.36+ (`git hook run`). On older git those fail with `COMMIT_REJECTED` and change nothing.
- **Snapshot:** before integration or stacking, dirty work is committed on the participant branch (no hooks; your identity and signing apply).
- **Mid-operation guard:** fails fast with `WORKTREE_CONFLICT` if `MERGE_HEAD`, `REBASE_HEAD`, or `CHERRY_PICK_HEAD` exists in `rootCwd`.
- **Dry run (`dryRun: true`):** previews conflicts in a detached worktree under `.ansambel/staging/`, without hooks or signing, then removes it.
- **Cleanup:** on clean non-dry-run integration (unless `keepWorktree: true`), removes the worktree, prunes, and deletes the `dirijen/coord/...` branch.
